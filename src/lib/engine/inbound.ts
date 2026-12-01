import "server-only";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import { resend, replyTokenFromAddresses, type ReceivedEmail } from "@/lib/email/resend";
import { extractEmailAddress, htmlToText, isAutoReply, isBounceSender, parseInviteCode, splitAddressList, stripQuoted } from "@/lib/email/parse";
import { audit, enqueue } from "./queue";

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SyncResult { scanned: number; ingested: number; matched: number; mode: string; error?: string }

const hdr = (h: Record<string, string | string[]> | undefined, name: string): string | undefined => {
  if (!h) return undefined;
  const key = Object.keys(h).find((k) => k.toLowerCase() === name);
  const v = key ? h[key] : undefined;
  return Array.isArray(v) ? v.join(" ") : v;
};

/** Polling fallback: lists recent received emails and ingests any not yet stored (webhooks may be missed or delayed). */
export async function pollReceived(): Promise<SyncResult> {
  const sql = db();
  if (!process.env.RESEND_API_KEY) return { scanned: 0, ingested: 0, matched: 0, mode: "not-configured" };
  const lease = await sql`update mail_state set poll_lease_until = now() + interval '90 seconds'
    where id = 1 and (poll_lease_until is null or poll_lease_until < now()) returning id`;
  if (!lease.length) return { scanned: 0, ingested: 0, matched: 0, mode: "busy" };
  const result: SyncResult = { scanned: 0, ingested: 0, matched: 0, mode: "poll" };
  try {
    const list = await resend.listReceived({ limit: 100 });
    const ids = list.data.map((e) => e.id);
    result.scanned = ids.length;
    if (ids.length) {
      const known = new Set((await sql`select provider_message_id from email_messages where provider_message_id = any(${ids})`).map((r: any) => r.provider_message_id));
      for (const id of ids.filter((x) => !known.has(x)).reverse()) { // oldest first
        const r = await ingestReceived(id);
        if (r.ingested) result.ingested++;
        if (r.matched) result.matched++;
      }
    }
    await sql`update mail_state set last_poll_at = now(), last_poll_error = null, poll_lease_until = null where id = 1`;
    return result;
  } catch (e) {
    const msg = (e as Error).message;
    await sql`update mail_state set last_poll_error = ${msg.slice(0, 500)}, poll_lease_until = null where id = 1`;
    return { ...result, error: msg };
  }
}

async function findInvitation(sql: any, to: string[], h: Record<string, string | string[]>, from: string | null, subject: string) {
  // 1. Per-invitation reply address (partnerships+<token>@domain) — exact and unique.
  const token = replyTokenFromAddresses(to);
  if (token) {
    const [byToken] = await sql`select i.id, c.email as creator_email, 'reply-address' as how from invitations i join creators c on c.id = i.creator_id
      where i.reply_token = ${token}`;
    if (byToken) return byToken;
  }
  // 2. In-Reply-To / References against Message-IDs we sent.
  const refs = [hdr(h, "in-reply-to"), hdr(h, "references")].filter(Boolean).join(" ").match(/<[^>]+>/g) ?? [];
  if (refs.length) {
    const [byRef] = await sql`select i.id, c.email as creator_email, 'references' as how from email_messages m
      join invitations i on i.id = m.invitation_id join creators c on c.id = i.creator_id
      where m.direction = 'OUTBOUND' and m.rfc_message_id = any(${refs}) and m.kind not in ('ESCALATION','SUMMARY')
      order by m.created_at desc limit 1`;
    if (byRef) return byRef;
  }
  // 3. Invite ID in the subject + the exact sender address, most recent live campaign (never by name).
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

/** Fetches one received email from Resend and stores it exactly once; queues the agent if it belongs to an invitation. */
export async function ingestReceived(emailId: string): Promise<{ ingested: boolean; matched: boolean }> {
  const sql = db();
  const [exists] = await sql`select 1 from email_messages where provider_message_id = ${emailId}`;
  if (exists) return { ingested: false, matched: false };
  const email: ReceivedEmail = await resend.getReceived(emailId);
  const h = email.headers ?? {};
  const from = extractEmailAddress(hdr(h, "from") ?? email.from);
  const subject = email.subject ?? hdr(h, "subject") ?? "";
  const sender = (process.env.EMAIL_FROM ?? "").split("@")[1]?.toLowerCase();
  if (from && sender && from.endsWith(`@${sender}`)) return { ingested: false, matched: false }; // our own mail looping back
  const to = [...(email.to ?? []), ...splitAddressList(hdr(h, "to")), ...splitAddressList(hdr(h, "delivered-to"))].map((x) => x.toLowerCase());
  const body = (email.text && email.text.trim()) || (email.html && !email.html.startsWith("data:") ? htmlToText(email.html) : "") || "";
  const cleanBody = stripQuoted(body) || body.slice(0, 2000);
  const receivedAt = email.created_at ? new Date(email.created_at) : new Date();
  const bounce = isBounceSender(from) || /multipart\/report/i.test(hdr(h, "content-type") ?? "");
  const inv = await findInvitation(sql, to, h, from, subject);

  let kind = "REPLY";
  let status = "RECEIVED";
  let note: string | null = null;
  if (!inv) { kind = bounce ? "BOUNCE" : "UNMATCHED"; status = "IGNORED"; note = "No matching invitation"; }
  else if (bounce) kind = "BOUNCE";
  else if (isAutoReply(Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(" ") : v])), subject)) kind = "AUTO_REPLY";
  else if (from !== String(inv.creator_email).trim().toLowerCase()) {
    kind = "OTHER_SENDER"; status = "IGNORED"; note = `Sender ${from} is not the creator's roster address ${inv.creator_email}`;
  }

  const rows = await sql`
    insert into email_messages (campaign_id, invitation_id, direction, kind, status, from_email, to_emails, subject, body_text, body_clean, body_hash,
      provider_message_id, rfc_message_id, in_reply_to, references_header, received_at, error)
    values ((select campaign_id from invitations where id = ${inv?.id ?? null}), ${inv?.id ?? null}, 'INBOUND', ${kind}, ${status}, ${from},
      ${to.slice(0, 20)}, ${subject.slice(0, 500)}, ${inv ? body.slice(0, 20000) : ""}, ${inv ? cleanBody.slice(0, 8000) : null},
      ${inv ? sha256(cleanBody.replace(/\s+/g, " ").trim().toLowerCase()) : null}, ${emailId}, ${email.message_id ?? hdr(h, "message-id") ?? null},
      ${hdr(h, "in-reply-to") ?? null}, ${hdr(h, "references")?.slice(0, 4000) ?? null}, ${receivedAt}, ${note})
    on conflict (provider_message_id) do nothing
    returning id, campaign_id`;
  const row = rows[0];
  if (!row) return { ingested: false, matched: Boolean(inv) }; // duplicate delivery — already stored
  if (inv) {
    await audit(sql, { campaignId: row.campaign_id, invitationId: inv.id, action: "email.received",
      details: { kind, from, provider_message_id: emailId, matched_by: inv.how, note } });
    if (status === "RECEIVED") {
      await sql`update invitations set last_inbound_at = greatest(coalesce(last_inbound_at, ${receivedAt}), ${receivedAt}) where id = ${inv.id}`;
      await enqueue(sql, { type: "PROCESS_INBOUND", campaignId: row.campaign_id, invitationId: inv.id, messageId: row.id, dedupeKey: `inbound:${row.id}`, maxAttempts: 5 });
    }
  }
  return { ingested: true, matched: Boolean(inv) };
}

/** Delivery events for emails we sent (email.delivered / email.bounced / email.failed / email.complained). */
export async function handleDeliveryEvent(type: string, providerId: string, detail: string | null) {
  const sql = db();
  const event = type.replace(/^email\./, "");
  const [m] = await sql`update email_messages set delivery_status = ${event},
      status = case when ${event} in ('bounced','failed') then 'BOUNCED'::message_status else status end,
      error = case when ${event} in ('bounced','failed') then ${detail ?? `Delivery ${event}`} else error end
    where provider_message_id = ${providerId} and direction = 'OUTBOUND' returning id, invitation_id, campaign_id, kind`;
  if (!m) return;
  await audit(sql, { campaignId: m.campaign_id, invitationId: m.invitation_id, action: `email.${event}`, details: { kind: m.kind, provider_message_id: providerId, detail } });
  if ((event === "bounced" || event === "failed") && m.invitation_id && m.kind !== "ESCALATION" && m.kind !== "SUMMARY") {
    const { createEscalation } = await import("./escalations");
    await sql.begin(async (tx: any) => {
      const [inv] = await tx`select status from invitations where id = ${m.invitation_id} for update`;
      if (inv && !["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"].includes(inv.status))
        await createEscalation(tx, m.invitation_id, { category: "DELIVERY_FAILURE", reason: `Our email to the creator ${event}${detail ? `: ${detail}` : ""}.`,
          decisionRequired: "Verify the creator's email address and contact them another way, or close the invitation." });
    });
  }
}
