import "server-only";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { buildRawMessage, formatAddress, headerMap, replyAddressFor } from "@/lib/gmail/mime";
import { GmailApiError, GmailAuthError, getActiveAccount, gmail, gmailApi } from "@/lib/gmail/client";
import { acquireLease, audit, enqueue, getSettings, InvitationBusy, releaseLease } from "./queue";
import { createEscalation } from "./escalations";
import { isTerminal, type InvitationStatus } from "@/lib/negotiation/types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sql = any;

export const CREATOR_KINDS = ["INVITE", "REMINDER", "CONFIRMATION", "PROPOSE_FEE", "COUNTER_MAX", "DECLINE_OVER_MAX", "DECLINE_ACK",
  "CLARIFICATION", "CLOSE_UNCLEAR", "ANSWER_QUESTION", "HOLDING", "MANAGER_UPDATE"];

/** Queues a creator-facing email in the invitation's thread. Recipient is always the roster address. */
export async function queueCreatorEmail(sql: Sql, inv: { id: string; campaign_id: string; subject: string | null; creator_email: string },
  kind: string, subject: string, body: string, opts: { allowAfterTerminal?: boolean; idempotencyKey?: string } = {}) {
  const [m] = await sql`
    insert into email_messages (campaign_id, invitation_id, direction, kind, status, to_emails, subject, body_text, idempotency_key, allow_after_terminal)
    values (${inv.campaign_id}, ${inv.id}, 'OUTBOUND', ${kind}, 'QUEUED', ${[inv.creator_email]}, ${subject}, ${body},
            ${opts.idempotencyKey ?? `${kind}:${inv.id}:${crypto.randomUUID()}`}, ${opts.allowAfterTerminal ?? false})
    on conflict (idempotency_key) do nothing
    returning id`;
  if (m) await enqueue(sql, { type: "SEND_EMAIL", campaignId: inv.campaign_id, invitationId: inv.id, messageId: m.id, dedupeKey: `send:${m.id}`, maxAttempts: 20 });
  return m?.id as string | undefined;
}

export class SendBlocked extends Error {}

/** Sends one queued message via the Gmail API. Idempotent: safe to call repeatedly for the same message. */
export async function sendQueuedMessage(messageId: string): Promise<"sent" | "cancelled" | "noop"> {
  const sql = db();
  // Creator emails hold the invitation lease for the whole guard → send → record sequence, so a concurrent
  // cutoff/agent decision can never close the invitation while its email is in flight.
  const [head] = await sql`select invitation_id, kind from email_messages where id = ${messageId}`;
  if (!head) return "noop";
  const leased = head.invitation_id && CREATOR_KINDS.includes(head.kind);
  const lease = leased ? await acquireLease(head.invitation_id) : null;
  if (leased && !lease) throw new InvitationBusy(head.invitation_id);
  try {
    return await sendLocked(messageId);
  } finally {
    if (lease) await releaseLease(head.invitation_id, lease);
  }
}

async function sendLocked(messageId: string): Promise<"sent" | "cancelled" | "noop"> {
  const sql = db();
  const [m] = await sql`
    select m.*, i.status as inv_status, i.thread_id as inv_thread, i.reply_token, i.invite_code, c.email as creator_email, cp.status as campaign_status
    from email_messages m
    left join invitations i on i.id = m.invitation_id
    left join creators c on c.id = i.creator_id
    left join campaigns cp on cp.id = m.campaign_id
    where m.id = ${messageId}`;
  if (!m || m.direction !== "OUTBOUND") return "noop";
  if (["ACCEPTED", "CANCELLED", "BOUNCED"].includes(m.status)) return "noop";

  const isCreatorMail = CREATOR_KINDS.includes(m.kind);
  const cancel = async (reason: string) => {
    await sql`update email_messages set status = 'CANCELLED', error = ${reason} where id = ${messageId} and status in ('QUEUED','FAILED','SENDING')`;
    await audit(sql, { campaignId: m.campaign_id, invitationId: m.invitation_id, action: "email.cancelled", details: { kind: m.kind, reason } });
    return "cancelled" as const;
  };

  // ---- pre-send guards (re-checked at send time, never trusted from queue time) ----
  if (isCreatorMail) {
    const to = (m.to_emails as string[])[0];
    // Exact recipient verification: must be the address uploaded in the roster for this invitation.
    if (m.to_emails.length !== 1 || to !== m.creator_email) return cancel(`Recipient ${to} does not match roster address ${m.creator_email}`);
    const [dnc] = await sql`select 1 from do_not_contact where email_normalized = ${to.trim().toLowerCase()}`;
    if (dnc) return cancel("Recipient is on the do-not-contact list");
    if (m.campaign_status === "CANCELLED") return cancel("Campaign cancelled");
    if (isTerminal(m.inv_status as InvitationStatus) && !m.allow_after_terminal) return cancel(`Invitation already ${m.inv_status}`);
    if (m.kind === "REMINDER" && m.inv_status !== "CONTACTED") return cancel(`Reminder no longer applicable (status ${m.inv_status})`);
  }

  const acct = await getActiveAccount();
  if (!acct) throw new GmailAuthError("No Gmail account connected. Connect Gmail in Settings.");
  if (acct.status === "REAUTH_REQUIRED") throw new GmailAuthError("Gmail needs to be reconnected in Settings.");

  // ---- crash recovery: a previous attempt may have reached Gmail before we recorded it ----
  if (m.status === "SENDING" && m.rfc_message_id) {
    const found = await gmailApi.list(acct, `rfc822msgid:${m.rfc_message_id.replace(/[<>]/g, "")} in:sent`);
    const hit = found.messages?.[0];
    if (hit) {
      await markAccepted(sql, m, hit.id, hit.threadId, m.rfc_message_id, acct.email, acct.email);
      return "sent";
    }
  }

  // ---- threading: same Gmail thread; In-Reply-To the latest message in the conversation ----
  let threadId: string | null = null;
  let inReplyTo: string | null = null;
  let references: string | null = null;
  if (isCreatorMail && m.invitation_id) {
    threadId = m.inv_thread ?? null;
    const chain = await sql`select rfc_message_id from email_messages where invitation_id = ${m.invitation_id}
      and rfc_message_id is not null and kind not in ('ESCALATION','SUMMARY') and status in ('ACCEPTED','RECEIVED','PROCESSED','IGNORED')
      order by coalesce(sent_at, received_at, created_at)`;
    const ids = chain.map((r: any) => r.rfc_message_id as string);
    if (ids.length) {
      inReplyTo = ids[ids.length - 1];
      references = [...new Set([ids[0], ...ids.slice(-9)])].join(" ");
    }
  }

  const settings = await getSettings();
  const replyTo = isCreatorMail && m.reply_token ? replyAddressFor(acct.email, m.reply_token) : acct.email;
  const rfcId = m.rfc_message_id ?? `<${crypto.randomUUID()}.glowleaf@${acct.email.split("@")[1] ?? "glowleaf.local"}>`;
  const raw = buildRawMessage({
    from: formatAddress(acct.email, settings.sender_display_name),
    to: m.to_emails,
    replyTo,
    subject: m.subject,
    body: m.body_text,
    messageId: rfcId,
    inReplyTo, references,
    extraHeaders: m.invite_code ? { "X-Glowleaf-Invite": m.invite_code } : {},
  });

  await sql`update email_messages set status = 'SENDING', attempts = attempts + 1, rfc_message_id = ${rfcId}, from_email = ${acct.email},
    in_reply_to = ${inReplyTo}, references_header = ${references} where id = ${messageId}`;
  try {
    const res = await gmailApi.send(acct, raw, threadId);
    // Read back the Message-ID Gmail actually stored, so creators' In-Reply-To headers always match.
    let storedRfc = rfcId;
    try {
      const meta = await gmail<{ payload?: { headers?: { name: string; value: string }[] } }>(acct, `messages/${res.id}`, { query: { format: "metadata", metadataHeaders: "Message-ID" } });
      storedRfc = headerMap(meta.payload as any)["message-id"] ?? rfcId;
    } catch { /* keep generated id */ }
    await markAccepted(sql, m, res.id, res.threadId, storedRfc, acct.email, replyTo);
    return "sent";
  } catch (e) {
    const err = e as Error;
    const retryable = e instanceof GmailAuthError || (e instanceof GmailApiError && e.retryable);
    await sql`update email_messages set status = 'FAILED', error = ${err.message.slice(0, 1000)} where id = ${messageId}`;
    await audit(sql, { campaignId: m.campaign_id, invitationId: m.invitation_id, action: "email.send_failed", details: { kind: m.kind, error: err.message, retryable } });
    throw e;
  }
}

async function markAccepted(sql: Sql, m: any, providerId: string, threadId: string, rfcId: string, sender: string, replyTo: string) {
  const settings = await getSettings();
  await sql.begin(async (tx: Sql) => {
    await tx`update email_messages set status = 'ACCEPTED', provider_message_id = ${providerId}, thread_id = ${threadId},
      rfc_message_id = ${rfcId}, from_email = ${sender}, sent_at = now(), error = null where id = ${m.id}`;
    if (CREATOR_KINDS.includes(m.kind) && m.invitation_id) {
      await tx`update invitations set thread_id = coalesce(thread_id, ${threadId}),
        root_rfc_message_id = coalesce(root_rfc_message_id, ${rfcId}), last_rfc_message_id = ${rfcId}, last_outbound_at = now()
        where id = ${m.invitation_id}`;
      if (m.kind === "INVITE") {
        const [inv] = await tx`update invitations set status = 'CONTACTED', contacted_at = now(), current_offer = standard_fee,
          next_action = 'REMINDER', next_action_at = now() + make_interval(mins => ${settings.reminder_after_minutes})
          where id = ${m.invitation_id} and status = 'READY' returning id, campaign_id`;
        if (inv) {
          await tx`insert into negotiation_events (invitation_id, event_type, from_status, to_status, fee, details)
            select id, 'INITIAL_OFFER', 'READY', 'CONTACTED', standard_fee, '{}'::jsonb from invitations where id = ${m.invitation_id}`;
          await enqueue(tx, { type: "SEND_REMINDER", campaignId: inv.campaign_id, invitationId: m.invitation_id,
            runAt: new Date(Date.now() + settings.reminder_after_minutes * 60_000), dedupeKey: `reminder:${m.invitation_id}` });
        }
      }
      if (m.kind === "REMINDER") await tx`update invitations set next_action = 'CUTOFF', next_action_at = (select cutoff_at from campaigns where id = ${m.campaign_id}) where id = ${m.invitation_id}`;
    }
    if (m.kind === "SUMMARY") await tx`update campaigns set status = 'COMPLETED', completed_at = now() where id = ${m.campaign_id}`;
    await audit(tx, { campaignId: m.campaign_id, invitationId: m.invitation_id, action: "email.accepted",
      details: { kind: m.kind, to: m.to_emails, provider_message_id: providerId, thread_id: threadId, reply_to: replyTo } });
  });
}

/** Called when a send has failed permanently. Invitations are never silently lost: they are escalated. */
export async function onPermanentSendFailure(messageId: string, error: string) {
  const sql = db();
  const [m] = await sql`select m.*, i.status as inv_status from email_messages m left join invitations i on i.id = m.invitation_id where m.id = ${messageId}`;
  if (!m) return;
  await sql`update email_messages set status = 'FAILED', error = ${error.slice(0, 1000)} where id = ${messageId}`;
  if (m.kind === "INVITE" && m.inv_status === "READY") {
    await sql.begin(async (tx: Sql) => {
      await createEscalation(tx, m.invitation_id, { category: "DELIVERY_FAILURE", reason: `The invitation email could not be sent: ${error.slice(0, 300)}`,
        decisionRequired: "Check the creator's email address and contact them directly, or close this invitation." });
    });
  }
}

export const appLink = (path: string) => `${env.appUrl()}${path}`;
