import "server-only";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import { mailbox, mailConfig, replyTokenFromAddresses, type InboundMail } from "@/lib/email/mailbox";
import { htmlToText, isAutoReply, isBounceSender, parseInviteCode, stripQuoted } from "@/lib/email/parse";
import { audit, enqueue } from "./queue";

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SyncResult { scanned: number; ingested: number; matched: number; mode: string; error?: string }

/**
 * Reads new mail from the connected mailbox (IMAP) after the stored UID checkpoint and ingests creator replies.
 * Runs every minute from the cron tick; a lease prevents two overlapping syncs.
 */
export async function syncInbox(): Promise<SyncResult> {
  const sql = db();
  let user: string;
  try { user = mailConfig().user; } catch { return { scanned: 0, ingested: 0, matched: 0, mode: "not-configured" }; }
  const lease = await sql`update mail_state set poll_lease_until = now() + interval '90 seconds'
    where id = 1 and (poll_lease_until is null or poll_lease_until < now()) returning imap_uidvalidity, imap_last_uid`;
  if (!lease.length) return { scanned: 0, ingested: 0, matched: 0, mode: "busy" };
  const result: SyncResult = { scanned: 0, ingested: 0, matched: 0, mode: "imap" };
  try {
    const cur = lease[0];
    const r = await mailbox.fetchInbox({ uidValidity: cur.imap_uidvalidity, lastUid: cur.imap_last_uid === null ? null : Number(cur.imap_last_uid) });
    result.scanned = r.messages.length;
    let checkpoint = cur.imap_uidvalidity === r.uidValidity && cur.imap_last_uid !== null ? Number(cur.imap_last_uid) : 0;
    let failed: string | null = null;
    for (const m of r.messages) {
      try {
        const x = await ingestInbound(m, user);
        if (x.ingested) result.ingested++;
        if (x.matched) result.matched++;
        checkpoint = m.uid;
      } catch (e) {
        failed = (e as Error).message; // stop here; this message is retried on the next sync
        break;
      }
    }
    const newLast = failed ? checkpoint : r.lastUid;
    await sql`update mail_state set imap_uidvalidity = ${r.uidValidity}, imap_last_uid = ${newLast}, last_poll_at = now(),
      last_poll_error = ${failed}, poll_lease_until = null where id = 1`;
    return failed ? { ...result, error: failed } : result;
  } catch (e) {
    const msg = (e as Error).message;
    await sql`update mail_state set last_poll_error = ${msg.slice(0, 500)}, poll_lease_until = null where id = 1`;
    return { ...result, error: msg };
  }
}

async function findInvitation(sql: any, m: InboundMail) {
  // 1. Per-invitation reply address (user+<token>@domain), set as Reply-To on every creator email.
  const token = replyTokenFromAddresses(m.to);
  if (token) {
    const [byToken] = await sql`select i.id, c.email as creator_email, 'reply-address' as how from invitations i join creators c on c.id = i.creator_id
      where i.reply_token = ${token}`;
    if (byToken) return byToken;
  }
  // 2. In-Reply-To / References against Message-IDs we sent.
  const refs = [m.inReplyTo, m.references].filter(Boolean).join(" ").match(/<[^>]+>/g) ?? [];
  if (refs.length) {
    const [byRef] = await sql`select i.id, c.email as creator_email, 'references' as how from email_messages e
      join invitations i on i.id = e.invitation_id join creators c on c.id = i.creator_id
      where e.direction = 'OUTBOUND' and e.rfc_message_id = any(${refs}) and e.kind not in ('ESCALATION','SUMMARY')
      order by e.created_at desc limit 1`;
    if (byRef) return byRef;
  }
  // 3. Invite ID in the subject + the exact sender address, most recent live campaign (never by name).
  const code = parseInviteCode(m.subject);
  if (code && m.from) {
    const [bySubject] = await sql`select i.id, c.email as creator_email, 'subject+sender' as how from invitations i
      join creators c on c.id = i.creator_id join campaigns cp on cp.id = i.campaign_id
      where upper(i.invite_code) = upper(${code}) and c.email_normalized = ${m.from} and cp.status in ('ACTIVE','FINALIZING','COMPLETED')
      order by cp.launched_at desc nulls last limit 1`;
    if (bySubject) return bySubject;
  }
  return null;
}

/**
 * Stores one inbound email exactly once and queues the agent. Mail that matches no invitation is NOT stored:
 * the mailbox is the user's own, so unrelated personal mail never enters the database.
 */
export async function ingestInbound(m: InboundMail, ownAddress: string): Promise<{ ingested: boolean; matched: boolean }> {
  const sql = db();
  if (m.from && m.from === ownAddress.toLowerCase()) return { ingested: false, matched: false }; // our own mail
  const [exists] = await sql`select 1 from email_messages where provider_message_id = ${m.key}`;
  if (exists) return { ingested: false, matched: false };
  const inv = await findInvitation(sql, m);
  if (!inv) return { ingested: false, matched: false };

  const body = m.text || (m.html ? htmlToText(m.html) : "");
  const cleanBody = stripQuoted(body) || body.slice(0, 2000);
  const bounce = isBounceSender(m.from) || /multipart\/report/i.test(m.headers["content-type"] ?? "");
  let kind = "REPLY";
  let status = "RECEIVED";
  let note: string | null = null;
  if (bounce) kind = "BOUNCE";
  else if (isAutoReply(m.headers, m.subject)) kind = "AUTO_REPLY";
  else if (m.from !== String(inv.creator_email).trim().toLowerCase()) {
    kind = "OTHER_SENDER"; status = "IGNORED"; note = `Sender ${m.from} is not the creator's roster address ${inv.creator_email}`;
  }

  const rows = await sql`
    insert into email_messages (campaign_id, invitation_id, direction, kind, status, from_email, to_emails, subject, body_text, body_clean, body_hash,
      provider_message_id, rfc_message_id, in_reply_to, references_header, received_at, error)
    values ((select campaign_id from invitations where id = ${inv.id}), ${inv.id}, 'INBOUND', ${kind}, ${status}, ${m.from},
      ${m.to.slice(0, 20)}, ${m.subject.slice(0, 500)}, ${body.slice(0, 20000)}, ${cleanBody.slice(0, 8000)},
      ${sha256(cleanBody.replace(/\s+/g, " ").trim().toLowerCase())}, ${m.key}, ${m.messageId},
      ${m.inReplyTo}, ${m.references?.slice(0, 4000) ?? null}, ${m.date}, ${note})
    on conflict (provider_message_id) do nothing
    returning id, campaign_id`;
  const row = rows[0];
  if (!row) return { ingested: false, matched: true };
  await audit(sql, { campaignId: row.campaign_id, invitationId: inv.id, action: "email.received",
    details: { kind, from: m.from, provider_message_id: m.key, matched_by: inv.how, note } });
  if (status === "RECEIVED") {
    await sql`update invitations set last_inbound_at = greatest(coalesce(last_inbound_at, ${m.date}), ${m.date}) where id = ${inv.id}`;
    await enqueue(sql, { type: "PROCESS_INBOUND", campaignId: row.campaign_id, invitationId: inv.id, messageId: row.id, dedupeKey: `inbound:${row.id}`, maxAttempts: 5 });
  }
  return { ingested: true, matched: true };
}
