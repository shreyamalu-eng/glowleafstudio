import "server-only";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { MailConfigError, MailError, mailbox, mailConfig, replyAddressFor } from "@/lib/email/mailbox";
import { acquireLease, audit, enqueue, getSettings, InvitationBusy, releaseLease } from "./queue";
import { createEscalation } from "./escalations";
import { isTerminal, type InvitationStatus } from "@/lib/negotiation/types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sql = any;

export const CREATOR_KINDS = ["INVITE", "REMINDER", "CONFIRMATION", "PROPOSE_FEE", "COUNTER_MAX", "DECLINE_OVER_MAX", "DECLINE_ACK",
  "CLARIFICATION", "CLOSE_UNCLEAR", "ANSWER_QUESTION", "HOLDING", "MANAGER_UPDATE", "RSVP_CONFIRMED", "RSVP_DECLINED", "HOST_UPDATE"];

/** Queues a creator-facing email in the invitation's thread. Recipient is always the roster address. */
export async function queueCreatorEmail(sql: Sql, inv: { id: string; campaign_id: string; subject: string | null; creator_email: string },
  kind: string, subject: string, body: string, opts: { allowAfterTerminal?: boolean; idempotencyKey?: string; runAt?: Date } = {}) {
  const [m] = await sql`
    insert into email_messages (campaign_id, invitation_id, direction, kind, status, to_emails, subject, body_text, idempotency_key, allow_after_terminal)
    values (${inv.campaign_id}, ${inv.id}, 'OUTBOUND', ${kind}, 'QUEUED', ${[inv.creator_email]}, ${subject}, ${body},
            ${opts.idempotencyKey ?? `${kind}:${inv.id}:${crypto.randomUUID()}`}, ${opts.allowAfterTerminal ?? false})
    on conflict (idempotency_key) do nothing
    returning id`;
  if (m) await enqueue(sql, { type: "SEND_EMAIL", campaignId: inv.campaign_id, invitationId: inv.id, messageId: m.id, dedupeKey: `send:${m.id}`, maxAttempts: 20, runAt: opts.runAt });
  return m?.id as string | undefined;
}

export class SendBlocked extends Error {}

/** Sends one queued message from the connected mailbox (SMTP). Idempotent: safe to call repeatedly for the same message. */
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
    select m.*, i.status as inv_status, i.reply_token, i.invite_code, c.email as creator_email, cp.status as campaign_status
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

  const cfg = mailConfig(); // throws MailConfigError (retried) if not configured
  const settings = await getSettings();

  // ---- crash recovery: a previous attempt may have reached the server before we recorded it ----
  if (m.status === "SENDING" && m.rfc_message_id) {
    const already = await mailbox.existsInSent(m.rfc_message_id).catch(() => false);
    if (already) {
      await markAccepted(sql, m, m.rfc_message_id, m.rfc_message_id, cfg.user, cfg.user);
      return "sent";
    }
  }

  // ---- threading: reply to the creator's latest message (or our previous one) ----
  let inReplyTo: string | null = null;
  let references: string | null = null;
  if (isCreatorMail && m.invitation_id) {
    const chain = await sql`select rfc_message_id from email_messages where invitation_id = ${m.invitation_id}
      and rfc_message_id is not null and kind not in ('ESCALATION','SUMMARY') and status in ('ACCEPTED','RECEIVED','PROCESSED','IGNORED')
      order by coalesce(sent_at, received_at, created_at)`;
    const ids = chain.map((r: any) => r.rfc_message_id as string);
    if (ids.length) {
      inReplyTo = ids[ids.length - 1];
      references = [...new Set([ids[0], ...ids.slice(-9)])].join(" ");
    }
  }
  const replyTo = isCreatorMail && m.reply_token ? replyAddressFor(cfg.user, m.reply_token) : cfg.user;
  // Our own Message-ID, kept stable across retries so a duplicate can be detected in the Sent folder.
  const rfcId = m.rfc_message_id ?? `<${crypto.randomUUID()}.glowleaf@${cfg.user.split("@")[1]}>`;

  await sql`update email_messages set status = 'SENDING', attempts = attempts + 1, rfc_message_id = ${rfcId}, from_email = ${cfg.user},
    in_reply_to = ${inReplyTo}, references_header = ${references} where id = ${messageId}`;
  try {
    const res = await mailbox.send({
      fromName: settings.sender_display_name, to: m.to_emails, subject: m.subject, text: m.body_text,
      replyTo, messageId: rfcId, inReplyTo, references,
    });
    await markAccepted(sql, m, res.messageId, res.messageId, cfg.user, replyTo);
    return "sent";
  } catch (e) {
    const err = e as Error;
    const retryable = e instanceof MailConfigError || (e instanceof MailError && e.retryable);
    await sql`update email_messages set status = 'FAILED', error = ${err.message.slice(0, 1000)} where id = ${messageId}`;
    await audit(sql, { campaignId: m.campaign_id, invitationId: m.invitation_id, action: "email.send_failed", details: { kind: m.kind, error: err.message, retryable } });
    throw e;
  }
}

async function markAccepted(sql: Sql, m: any, providerId: string, rfcId: string | null, sender: string, replyTo: string) {
  const settings = await getSettings();
  // Each campaign carries its own reminder timing (event workbooks set it via reminder_gap_minutes).
  const [camp] = m.campaign_id ? await sql`select reminder_after_minutes from campaigns where id = ${m.campaign_id}` : [null];
  const reminderMinutes = Number(camp?.reminder_after_minutes ?? settings.reminder_after_minutes);
  await sql.begin(async (tx: Sql) => {
    await tx`update email_messages set status = 'ACCEPTED', provider_message_id = ${providerId}, rfc_message_id = ${rfcId},
      from_email = ${sender}, sent_at = now(), error = null where id = ${m.id}`;
    if (CREATOR_KINDS.includes(m.kind) && m.invitation_id) {
      await tx`update invitations set root_rfc_message_id = coalesce(root_rfc_message_id, ${rfcId}), last_rfc_message_id = coalesce(${rfcId}, last_rfc_message_id),
        last_outbound_at = now() where id = ${m.invitation_id}`;
      if (m.kind === "INVITE") {
        const [inv] = await tx`update invitations set status = 'CONTACTED', contacted_at = now(), current_offer = standard_fee,
          next_action = 'REMINDER', next_action_at = now() + make_interval(mins => ${reminderMinutes})
          where id = ${m.invitation_id} and status = 'READY' returning id, campaign_id`;
        if (inv) {
          await tx`insert into negotiation_events (invitation_id, event_type, from_status, to_status, fee, details)
            select id, 'INITIAL_OFFER', 'READY', 'CONTACTED', standard_fee, '{}'::jsonb from invitations where id = ${m.invitation_id}`;
          await enqueue(tx, { type: "SEND_REMINDER", campaignId: inv.campaign_id, invitationId: m.invitation_id,
            runAt: new Date(Date.now() + reminderMinutes * 60_000), dedupeKey: `reminder:${m.invitation_id}` });
        }
      }
      if (m.kind === "REMINDER") await tx`update invitations set next_action = 'CUTOFF', next_action_at = (select cutoff_at from campaigns where id = ${m.campaign_id}) where id = ${m.invitation_id}`;
    }
    if (m.kind === "SUMMARY") await tx`update campaigns set status = 'COMPLETED', completed_at = now() where id = ${m.campaign_id}`;
    await audit(tx, { campaignId: m.campaign_id, invitationId: m.invitation_id, action: "email.accepted",
      details: { kind: m.kind, to: m.to_emails, provider_message_id: providerId, reply_to: replyTo } });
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
