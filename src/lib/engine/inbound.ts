import "server-only";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import { GmailApiError, getActiveAccount, gmailApi, type EmailAccount } from "@/lib/gmail/client";
import { extractBody, extractEmailAddress, headerMap, isAutoReply, isBounce, parseInviteCode, replyTokenFromAddresses, splitAddressList, stripQuoted, type GmailMessage } from "@/lib/gmail/mime";
import { audit, enqueue } from "./queue";

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SyncResult { scanned: number; ingested: number; matched: number; mode: string; error?: string }

/** Pulls new mail via the History API; falls back to a recent-inbox scan when history is unavailable or as a safety net. */
export async function syncMailbox(opts: { scan?: boolean } = {}): Promise<SyncResult> {
  const sql = db();
  const acct = await getActiveAccount();
  if (!acct) return { scanned: 0, ingested: 0, matched: 0, mode: "no-account" };
  if (acct.status === "REAUTH_REQUIRED") return { scanned: 0, ingested: 0, matched: 0, mode: "reauth-required" };
  const lease = await sql`update email_accounts set sync_lease_until = now() + interval '90 seconds'
    where id = ${acct.id} and (sync_lease_until is null or sync_lease_until < now()) returning id`;
  if (!lease.length) return { scanned: 0, ingested: 0, matched: 0, mode: "busy" };

  const result: SyncResult = { scanned: 0, ingested: 0, matched: 0, mode: "history" };
  try {
    const ids = new Set<string>();
    let newHistoryId: string | null = null;
    if (acct.history_id) {
      try {
        let pageToken: string | undefined;
        do {
          const h = await gmailApi.history(acct, acct.history_id, pageToken);
          for (const rec of h.history ?? []) for (const a of rec.messagesAdded ?? []) {
            const labels = a.message.labelIds ?? [];
            if (!labels.includes("SENT") && !labels.includes("DRAFT")) ids.add(a.message.id);
          }
          newHistoryId = h.historyId;
          pageToken = h.nextPageToken;
        } while (pageToken);
      } catch (e) {
        if (e instanceof GmailApiError && e.status === 404) { result.mode = "history-expired-resync"; opts.scan = true; }
        else throw e;
      }
    } else {
      result.mode = "initial";
      opts.scan = true;
    }
    if (!newHistoryId) newHistoryId = (await gmailApi.profile(acct)).historyId;

    if (opts.scan) {
      // Safety-net scan of recent inbox mail; already-known messages are skipped cheaply.
      const list = await gmailApi.list(acct, "in:inbox newer_than:3d");
      for (const m of list.messages ?? []) ids.add(m.id);
      if (result.mode === "history") result.mode = "history+scan";
    }

    const all = [...ids];
    result.scanned = all.length;
    if (all.length) {
      const known = await sql`select provider_message_id from email_messages where provider_message_id = any(${all})`;
      const knownSet = new Set(known.map((r: any) => r.provider_message_id));
      for (const id of all) {
        if (knownSet.has(id)) continue;
        const r = await ingestMessage(acct, id);
        if (r.ingested) result.ingested++;
        if (r.matched) result.matched++;
      }
    }
    // Checkpoint only after every message in this window was ingested.
    await sql`update email_accounts set history_id = ${newHistoryId}, last_sync_at = now(), last_sync_error = null, sync_lease_until = null where id = ${acct.id}`;
    return result;
  } catch (e) {
    const msg = (e as Error).message;
    await sql`update email_accounts set last_sync_error = ${msg.slice(0, 500)}, sync_lease_until = null where id = ${acct.id}`;
    return { ...result, error: msg };
  }
}

async function findInvitation(sql: any, msg: GmailMessage, h: Record<string, string>, from: string | null, subject: string) {
  // 1. Gmail thread id — each invitation has its own thread.
  const [byThread] = await sql`select i.id, c.email as creator_email, 'thread' as how from invitations i join creators c on c.id = i.creator_id
    where i.thread_id = ${msg.threadId}`;
  if (byThread) return byThread;
  // 2. Per-invitation reply address (sender+<token>@domain), set as Reply-To on every creator email.
  const token = replyTokenFromAddresses([...splitAddressList(h["to"]), ...splitAddressList(h["cc"]), ...splitAddressList(h["delivered-to"])]);
  if (token) {
    const [byToken] = await sql`select i.id, c.email as creator_email, 'reply-address' as how from invitations i join creators c on c.id = i.creator_id
      where i.reply_token = ${token}`;
    if (byToken) return byToken;
  }
  // 3. In-Reply-To / References against Message-IDs we sent.
  const refs = [h["in-reply-to"], h["references"]].filter(Boolean).join(" ").match(/<[^>]+>/g) ?? [];
  if (refs.length) {
    const [byRef] = await sql`select i.id, c.email as creator_email, 'references' as how from email_messages m
      join invitations i on i.id = m.invitation_id join creators c on c.id = i.creator_id
      where m.direction = 'OUTBOUND' and m.rfc_message_id = any(${refs}) and m.kind not in ('ESCALATION','SUMMARY')
      order by m.created_at desc limit 1`;
    if (byRef) return byRef;
  }
  // 4. Invite ID in subject + exact sender address, most recent live campaign (never by name).
  const code = parseInviteCode(subject);
  if (code && from) {
    const [bySubject] = await sql`select i.id, c.email as creator_email, 'subject+sender' as how from invitations i
      join creators c on c.id = i.creator_id join campaigns cp on cp.id = i.campaign_id
      where upper(i.invite_code) = upper(${code}) and c.email_normalized = ${from} and cp.status in ('ACTIVE','FINALIZING','COMPLETED')
      order by cp.launched_at desc nulls last limit 1`;
    if (bySubject) return bySubject;
  }
  return null;
}

export async function ingestMessage(acct: EmailAccount, gmailId: string): Promise<{ ingested: boolean; matched: boolean }> {
  const sql = db();
  const msg = await gmailApi.get(acct, gmailId);
  const labels = msg.labelIds ?? [];
  const h = headerMap(msg.payload);
  const from = extractEmailAddress(h["from"]);
  const subject = h["subject"] ?? "";
  if (labels.includes("SENT") || labels.includes("DRAFT") || from === acct.email.toLowerCase()) {
    // our own message (e.g. a send we haven't recorded yet) — never treat as a creator reply
    return { ingested: false, matched: false };
  }
  const body = extractBody(msg.payload);
  const clean = stripQuoted(body) || body.slice(0, 2000);
  const receivedAt = msg.internalDate ? new Date(Number(msg.internalDate)) : new Date();
  const bounce = isBounce(h, from, msg.payload);
  const inv = await findInvitation(sql, msg, h, from, subject);

  let kind = "REPLY";
  let status = "RECEIVED";
  let note: string | null = null;
  if (!inv) { kind = bounce ? "BOUNCE" : "UNMATCHED"; status = "IGNORED"; note = "No matching invitation"; }
  else if (bounce) kind = "BOUNCE";
  else if (isAutoReply(h, subject)) { kind = "AUTO_REPLY"; }
  else if (from !== String(inv.creator_email).trim().toLowerCase()) {
    kind = "OTHER_SENDER"; status = "IGNORED"; note = `Sender ${from} is not the creator's roster address ${inv.creator_email}`;
  }

  const rows = await sql`
    insert into email_messages (campaign_id, invitation_id, direction, kind, status, from_email, to_emails, subject, body_text, body_clean, body_hash,
      provider_message_id, thread_id, rfc_message_id, in_reply_to, references_header, received_at, error)
    values ((select campaign_id from invitations where id = ${inv?.id ?? null}), ${inv?.id ?? null}, 'INBOUND', ${kind}, ${status}, ${from},
      ${splitAddressList(h["to"])}, ${subject.slice(0, 500)}, ${inv ? body.slice(0, 20000) : ""}, ${inv ? clean.slice(0, 8000) : null},
      ${inv ? sha256(clean.replace(/\s+/g, " ").trim().toLowerCase()) : null}, ${gmailId}, ${msg.threadId}, ${h["message-id"] ?? null},
      ${h["in-reply-to"] ?? null}, ${h["references"]?.slice(0, 4000) ?? null}, ${receivedAt}, ${note})
    on conflict (provider_message_id) do nothing
    returning id, campaign_id`;
  const row = rows[0];
  if (!row) return { ingested: false, matched: Boolean(inv) }; // duplicate notification — already stored
  if (inv) {
    await audit(sql, { campaignId: row.campaign_id, invitationId: inv.id, action: "email.received",
      details: { kind, from, provider_message_id: gmailId, matched_by: inv.how, note } });
    if (status === "RECEIVED") {
      await sql`update invitations set last_inbound_at = greatest(coalesce(last_inbound_at, ${receivedAt}), ${receivedAt}) where id = ${inv.id}`;
      await enqueue(sql, { type: "PROCESS_INBOUND", campaignId: row.campaign_id, invitationId: inv.id, messageId: row.id, dedupeKey: `inbound:${row.id}`, maxAttempts: 5 });
    }
  }
  return { ingested: true, matched: Boolean(inv) };
}
