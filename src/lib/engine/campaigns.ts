import "server-only";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import { validateWorkbook, type WorkbookValidation } from "@/lib/workbook/validate";
import { creatorSubject, eventSubject, eventTemplate, formatSummaryFee, SUMMARY_SUBJECT, templateBody } from "@/lib/negotiation/compose";
import { isTerminal, type InvitationStatus } from "@/lib/negotiation/types";
import { mailbox, mailConfig, MailConfigError } from "@/lib/email/mailbox";
import { audit, cancelInvitationJobs, enqueue, getSettings } from "./queue";
import { queueCreatorEmail } from "./outbound";
import { briefFor, eventBriefFor, loadInvitation } from "./processor";
import { storeWorkbook } from "./storage";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sql = any;

export interface CreateCampaignResult {
  ok: boolean;
  campaignId: string | null;
  validation: WorkbookValidation;
  doNotContact: string[];
}

export async function createCampaignFromWorkbook(buf: Buffer, filename: string, createdBy: string | null = null): Promise<CreateCampaignResult> {
  const validation = validateWorkbook(buf);
  const sql = db();
  const digest = sha256(buf);
  const name = validation.preview?.campaigns.join(" / ") || filename.replace(/\.(xlsx|xls)$/i, "") || "Untitled campaign";
  const path = await storeWorkbook(buf, filename, digest).catch(() => null);

  const vjson = JSON.stringify({ ok: validation.ok, kind: validation.kind, errors: validation.errors, warnings: validation.warnings, preview: validation.preview });
  const ev = validation.kind === "EVENT" ? validation.event ?? null : null;
  if (!validation.ok) {
    // Persist the failed attempt for the audit trail; nothing else is created and nothing is sent.
    const [c] = await sql`insert into campaigns (name, status, workbook_filename, workbook_path, workbook_sha256, validation, created_by)
      values (${name}, 'VALIDATION_FAILED', ${filename}, ${path}, ${digest}, ${vjson}::text::jsonb, ${createdBy}) returning id`;
    await audit(sql, { campaignId: c.id, action: "campaign.validation_failed", details: { errors: validation.errors.length, filename } });
    return { ok: false, campaignId: c.id, validation, doNotContact: [] };
  }

  const settings = await getSettings();
  const emails = validation.creators.map((c) => c.email.trim().toLowerCase());
  const dnc = (await sql`select email_normalized from do_not_contact where email_normalized = any(${emails})`).map((r: any) => r.email_normalized as string);
  const campaignId = await sql.begin(async (tx: Sql) => {
    // Event workbooks carry their own timings (reminder gap, RSVP window) and venue capacity.
    const [c] = await tx`insert into campaigns (name, status, workbook_filename, workbook_path, workbook_sha256, validation, created_by,
        reminder_after_minutes, cutoff_minutes, kind, event_ref, venue_capacity)
      values (${ev ? ev.name : name}, 'READY', ${filename}, ${path}, ${digest}, ${vjson}::text::jsonb, ${createdBy},
        ${ev ? ev.reminderGapMinutes : settings.reminder_after_minutes}, ${ev ? ev.rsvpWindowMinutes : settings.cutoff_minutes},
        ${validation.kind}, ${ev?.eventId ?? null}, ${ev?.capacity ?? null})
      returning id`;
    const creatorIds = new Map<string, string>();
    for (const cr of validation.creators) {
      const [row] = await tx`insert into creators (campaign_id, creator_ref, name, email, niche, standard_fee, max_fee, vip)
        values (${c.id}, ${cr.creatorRef}, ${cr.name}, ${cr.email}, ${cr.niche}, ${cr.standardFee}, ${cr.maxFee}, ${Boolean(cr.vip)}) returning id`;
      creatorIds.set(cr.creatorRef.toUpperCase(), row.id);
    }
    let order = 0;
    for (const iv of validation.invitations) {
      const cr = validation.creators.find((x) => x.creatorRef.toUpperCase() === iv.creatorRef.toUpperCase())!;
      await tx`insert into invitations (campaign_id, creator_id, invite_code, sort_order, campaign_name, product, deliverables, posting_deadline,
          manager_email, standard_fee, max_fee, vip, subject)
        values (${c.id}, ${creatorIds.get(iv.creatorRef.toUpperCase())}, ${iv.inviteCode}, ${order++}, ${iv.campaign}, ${iv.product}, ${iv.deliverables},
          ${iv.postingDeadline}, ${iv.managerEmail}, ${cr.standardFee}, ${cr.maxFee}, ${Boolean(cr.vip)},
          ${ev ? eventSubject(iv.inviteCode, ev.name) : creatorSubject({ inviteCode: iv.inviteCode, campaign: iv.campaign })})`;
    }
    await audit(tx, { campaignId: c.id, action: "campaign.created", details: { filename, invitations: validation.invitations.length, do_not_contact: dnc } });
    return c.id as string;
  });
  return { ok: true, campaignId, validation, doNotContact: dnc };
}

export class LaunchError extends Error {}

/** Refuses to launch unless the mailbox credentials work, so invitations never sit unsent. */
export async function assertSendingReady() {
  try { mailConfig(); } catch (e) { throw new LaunchError(`${(e as MailConfigError).message} No emails were sent.`); }
  try { await mailbox.verify(); } catch (e) { throw new LaunchError(`Could not log in to the mailbox: ${(e as Error).message} No emails were sent.`); }
}

/** Explicit manager launch. Sends nothing unless the campaign is fully valid and the mailbox login works. */
export async function launchCampaign(campaignId: string, actor = "manager") {
  await assertSendingReady();
  const sql = db();
  return sql.begin(async (tx: Sql) => {
    const [c] = await tx`select * from campaigns where id = ${campaignId} for update`;
    if (!c) throw new LaunchError("Campaign not found.");
    if (c.status === "VALIDATION_FAILED") throw new LaunchError("This workbook failed validation. Upload a corrected workbook; no emails were sent.");
    if (c.status !== "READY") throw new LaunchError(`Campaign is already ${c.status}.`);
    const [{ ts }] = await tx`select now() as ts`;
    const cutoff = new Date(new Date(ts).getTime() + c.cutoff_minutes * 60_000);
    await tx`update campaigns set status = 'ACTIVE', launched_at = ${ts}, cutoff_at = ${cutoff} where id = ${campaignId}`;
    const invs = await tx`select i.*, c.name as creator_name, c.email as creator_email, (d.id is not null) as dnc
      from invitations i join creators c on c.id = i.creator_id left join do_not_contact d on d.email_normalized = c.email_normalized
      where i.campaign_id = ${campaignId} order by i.sort_order`;
    const settings = await getSettings();
    let queued = 0;
    for (const inv of invs) {
      if (inv.dnc) {
        await tx`update invitations set status = 'DECLINED', outcome_reason = 'Creator is on the do-not-contact list; not contacted' where id = ${inv.id}`;
        await tx`insert into negotiation_events (invitation_id, event_type, from_status, to_status, details) values (${inv.id}, 'DO_NOT_CONTACT', 'READY', 'DECLINED', '{}'::jsonb)`;
        continue;
      }
      const body = c.kind === "EVENT"
        ? eventTemplate("INVITE", eventBriefFor(inv, { ...c, cutoff_at: cutoff }, settings.sender_display_name))
        : templateBody("INVITE", briefFor(inv, settings.sender_display_name), Number(inv.standard_fee));
      await queueCreatorEmail(tx, { id: inv.id, campaign_id: campaignId, subject: inv.subject, creator_email: inv.creator_email },
        "INVITE", inv.subject, body, { idempotencyKey: `invite:${inv.id}`,
          // Event RSVPs: VIP guests are invited first; everyone else 20 seconds later.
          runAt: c.kind === "EVENT" && !inv.vip ? new Date(Date.now() + 20_000) : undefined });
      await tx`update invitations set next_action = 'SEND_INVITE', next_action_at = now() where id = ${inv.id}`;
      queued++;
    }
    await enqueue(tx, { type: "CAMPAIGN_CUTOFF", campaignId, runAt: cutoff, dedupeKey: `cutoff:${campaignId}` });
    await enqueue(tx, { type: "FINALIZE_CAMPAIGN", campaignId, dedupeKey: `finalize:${campaignId}:launch` });
    await audit(tx, { campaignId, action: "campaign.launched", actor, details: { queued, cutoff_at: cutoff } });
    return { queued, cutoffAt: cutoff };
  });
}

/** One reminder, only if the creator still hasn't replied at all. */
export async function handleReminder(invitationId: string) {
  const sql = db();
  await sql.begin(async (tx: Sql) => {
    const [inv] = await tx`select i.*, c.name as creator_name, c.email as creator_email, cp.status as campaign_status, cp.cutoff_at, cp.kind as campaign_kind,
        (select count(*)::int from email_messages m where m.invitation_id = i.id and m.direction = 'INBOUND' and m.kind in ('REPLY','OTHER_SENDER')) as replies,
        exists(select 1 from do_not_contact d where d.email_normalized = c.email_normalized) as dnc
      from invitations i join creators c on c.id = i.creator_id join campaigns cp on cp.id = i.campaign_id where i.id = ${invitationId} for update of i`;
    if (!inv) return;
    const skip = inv.status !== "CONTACTED" ? `status ${inv.status}` : inv.reminder_count > 0 ? "already reminded" : inv.replies > 0 ? "creator replied"
      : inv.campaign_status !== "ACTIVE" ? `campaign ${inv.campaign_status}` : inv.dnc ? "do not contact" : new Date(inv.cutoff_at) <= new Date() ? "past cutoff" : null;
    if (skip) { await audit(tx, { campaignId: inv.campaign_id, invitationId, action: "reminder.skipped", details: { reason: skip } }); return; }
    const settings = await getSettings();
    const body = inv.campaign_kind === "EVENT"
      ? eventTemplate("REMINDER", eventBriefFor(inv, { name: inv.campaign_name, cutoff_at: inv.cutoff_at }, settings.sender_display_name))
      : templateBody("REMINDER", briefFor(inv, settings.sender_display_name), Number(inv.current_offer ?? inv.standard_fee));
    await tx`update invitations set reminder_count = reminder_count + 1, next_action = 'CUTOFF', next_action_at = ${inv.cutoff_at} where id = ${invitationId}`;
    await queueCreatorEmail(tx, { id: inv.id, campaign_id: inv.campaign_id, subject: inv.subject, creator_email: inv.creator_email },
      "REMINDER", inv.subject, body, { idempotencyKey: `reminder:${invitationId}` });
    await audit(tx, { campaignId: inv.campaign_id, invitationId, action: "reminder.queued" });
  });
}

/** Two-hour cutoff: every invitation still waiting on the creator becomes NO_RESPONSE. Never manufactures confirmations. */
export async function handleCutoff(campaignId: string, attempt = 0): Promise<"done" | "deferred" | "noop"> {
  const sql = db();
  const [c] = await sql`select * from campaigns where id = ${campaignId}`;
  if (!c || c.status !== "ACTIVE") return "noop";
  // Give replies that already arrived a short grace period to be processed first.
  const [pending] = await sql`select count(*)::int as n from email_messages m join invitations i on i.id = m.invitation_id
    where i.campaign_id = ${campaignId} and m.direction = 'INBOUND' and m.status = 'RECEIVED'`;
  if (pending.n > 0 && attempt < 5) return "deferred";
  // Never close an invitation while one of its emails is mid-send (the send and the close would race).
  const [sending] = await sql`select count(*)::int as n from email_messages where campaign_id = ${campaignId} and direction = 'OUTBOUND'
    and status = 'SENDING' and updated_at > now() - interval '2 minutes'`;
  if (sending.n > 0 && attempt < 8) return "deferred";
  const outcome = await sql.begin(async (tx: Sql) => {
    const open = await tx`select i.id, i.status, i.lease_until, (select count(*)::int from email_messages m where m.invitation_id = i.id and m.kind = 'INVITE' and m.status = 'ACCEPTED') as sent
      from invitations i where i.campaign_id = ${campaignId} and i.status in ('READY','CONTACTED','NEGOTIATING','AWAITING_RESPONSE','CLARIFICATION') for update`;
    // A worker is mid-send or mid-decision on one of these invitations: let it finish first.
    if (attempt < 8 && open.some((i: any) => i.lease_until && new Date(i.lease_until) > new Date())) return "deferred" as const;
    for (const inv of open) {
      if (inv.status === "READY" || inv.sent === 0) {
        await tx`update email_messages set status = 'CANCELLED', error = 'Campaign cutoff reached before the invitation could be sent'
          where invitation_id = ${inv.id} and direction = 'OUTBOUND' and kind <> 'ESCALATION' and status in ('QUEUED','FAILED')`;
        const { createEscalation } = await import("./escalations");
        await createEscalation(tx, inv.id, { category: "DELIVERY_FAILURE", reason: "The invitation email could not be sent before the campaign cutoff.",
          decisionRequired: "Check the mailbox settings (MAIL_USER / MAIL_PASSWORD) and the creator's address, then contact the creator directly or close the invitation." });
        continue;
      }
      await tx`update invitations set status = 'NO_RESPONSE', outcome_reason = ${inv.status === "CONTACTED" ? "No reply by the campaign cutoff" : "No reply to our last message by the campaign cutoff"},
        next_action = null, next_action_at = null where id = ${inv.id}`;
      await cancelInvitationJobs(tx, inv.id);
      await tx`update email_messages set status = 'CANCELLED', error = 'Campaign cutoff reached'
        where invitation_id = ${inv.id} and direction = 'OUTBOUND' and status in ('QUEUED','FAILED') and not allow_after_terminal`;
      await tx`insert into negotiation_events (invitation_id, event_type, from_status, to_status, details) values (${inv.id}, 'CUTOFF', ${inv.status}, 'NO_RESPONSE', '{}'::jsonb)`;
    }
    await tx`update campaigns set status = 'FINALIZING' where id = ${campaignId} and status = 'ACTIVE'`;
    await audit(tx, { campaignId, action: "campaign.cutoff", details: { finalised_no_response: open.length } });
    return "closed" as const;
  });
  if (outcome === "deferred") return "deferred";
  await finalizeCampaign(campaignId);
  return "done";
}

export function buildSummary(rows: { invite_code: string; status: string; agreed_fee: number | null }[]): string {
  return rows.map((r) => `${r.invite_code} | ${r.status} | ${r.status === "CONFIRMED" && r.agreed_fee !== null ? formatSummaryFee(Number(r.agreed_fee)) : "-"}`).join("\n");
}

/** Sends exactly one summary once every invitation has a terminal automation outcome. */
export async function finalizeCampaign(campaignId: string): Promise<"sent" | "waiting" | "already" | "noop"> {
  const sql = db();
  return sql.begin(async (tx: Sql) => {
    const [c] = await tx`select * from campaigns where id = ${campaignId} for update`;
    if (!c || !["ACTIVE", "FINALIZING"].includes(c.status)) return "noop";
    const invs = await tx`select invite_code, status, agreed_fee, manager_email from invitations where campaign_id = ${campaignId} order by sort_order, invite_code`;
    if (!invs.length || invs.some((i: any) => !isTerminal(i.status as InvitationStatus))) return "waiting";
    const body = buildSummary(invs);
    const recipients = [...new Set(invs.map((i: any) => String(i.manager_email).trim().toLowerCase()))] as string[];
    const [s] = await tx`insert into campaign_summaries (campaign_id, idempotency_key, recipients, body)
      values (${campaignId}, ${`summary:${campaignId}`}, ${recipients}, ${body}) on conflict do nothing returning id`;
    if (!s) return "already";
    const [m] = await tx`insert into email_messages (campaign_id, direction, kind, status, to_emails, subject, body_text, idempotency_key, allow_after_terminal)
      values (${campaignId}, 'OUTBOUND', 'SUMMARY', 'QUEUED', ${recipients}, ${SUMMARY_SUBJECT}, ${body}, ${`summary:${campaignId}`}, true) returning id`;
    await tx`update campaign_summaries set email_message_id = ${m.id} where id = ${s.id}`;
    await tx`update campaigns set status = 'FINALIZING' where id = ${campaignId}`;
    await enqueue(tx, { type: "SEND_EMAIL", campaignId, messageId: m.id, dedupeKey: `send:${m.id}`, maxAttempts: 30 });
    await audit(tx, { campaignId, action: "campaign.summary_queued", details: { recipients, lines: invs.length } });
    return "sent";
  });
}

/** Timeout for invitations re-opened by a manager decision after the campaign cutoff. */
export async function handleInvitationTimeout(invitationId: string) {
  const sql = db();
  await sql.begin(async (tx: Sql) => {
    const [inv] = await tx`select id, status, campaign_id from invitations where id = ${invitationId} for update`;
    if (!inv || isTerminal(inv.status)) return;
    await tx`update invitations set status = 'NO_RESPONSE', outcome_reason = 'No reply after manager decision', next_action = null where id = ${invitationId}`;
    await tx`insert into negotiation_events (invitation_id, event_type, from_status, to_status, details) values (${invitationId}, 'TIMEOUT', ${inv.status}, 'NO_RESPONSE', '{}'::jsonb)`;
  });
}

export type ManagerDecision = "APPROVE_TERMS" | "REJECT_TERMS_CONTINUE" | "CLOSE_DECLINED" | "HANDLED_OFFLINE";

export async function decideEscalation(escalationId: string, decision: ManagerDecision, notes: string, decidedBy: string | null = null) {
  const sql = db();
  const settings = await getSettings();
  return sql.begin(async (tx: Sql) => {
    const [esc] = await tx`select * from escalations where id = ${escalationId} for update`;
    if (!esc) throw new LaunchError("Escalation not found.");
    if (esc.status !== "OPEN") throw new LaunchError("This escalation has already been resolved.");
    const inv = await loadInvitation(tx, esc.invitation_id);
    const [dnc] = await tx`select 1 from do_not_contact where email_normalized = ${String(inv.creator_email).toLowerCase()}`;
    if (dnc && (decision === "APPROVE_TERMS" || decision === "REJECT_TERMS_CONTINUE"))
      throw new LaunchError("This creator has opted out of contact; the negotiation cannot be resumed.");
    const brief = briefFor(inv, settings.sender_display_name);
    const offer = Number(inv.current_offer ?? inv.standard_fee);
    const isEvent = inv.campaign_kind === "EVENT";
    const ebrief = eventBriefFor(inv, { name: inv.cp_name, cutoff_at: inv.cutoff_at }, settings.sender_display_name);
    await tx`insert into manager_decisions (escalation_id, decision, notes, decided_by) values (${escalationId}, ${decision}, ${notes || null}, ${decidedBy})`;
    await tx`update escalations set status = 'RESOLVED', resolved_at = now() where id = ${escalationId}`;
    const target = { id: inv.id, campaign_id: inv.campaign_id, subject: inv.subject, creator_email: inv.creator_email };
    if (inv.status === "ESCALATED" && (decision === "APPROVE_TERMS" || decision === "REJECT_TERMS_CONTINUE")) {
      const note = decision === "APPROVE_TERMS"
        ? `Thanks for your patience. Our brand manager has reviewed your request${notes ? `: ${notes}` : " and is happy to go ahead on that basis."}`
        : `Thanks for your patience. Our brand manager has reviewed your request and unfortunately we can't accommodate it for this campaign${notes ? ` (${notes})` : ""}. Our offer for the original brief still stands.`;
      await tx`update invitations set status = 'AWAITING_RESPONSE', outcome_reason = null, next_action = 'AWAIT_CONFIRMATION' where id = ${inv.id}`;
      await queueCreatorEmail(tx, target, isEvent ? "HOST_UPDATE" : "MANAGER_UPDATE", inv.subject,
        isEvent ? eventTemplate("HOST_UPDATE", ebrief, { note: decision === "APPROVE_TERMS"
          ? `Thanks for your patience. Our host has looked at your request${notes ? `: ${notes}` : " and is happy to go ahead."}`
          : `Thanks for your patience. Our host has looked at your request and unfortunately we can't accommodate it${notes ? ` (${notes})` : ""}. You're still very welcome to join.` })
          : templateBody("MANAGER_UPDATE", brief, offer, { note }), { idempotencyKey: `decision:${escalationId}` });
      const ms = Math.max(new Date(inv.cutoff_at).getTime() - Date.now(), settings.cutoff_minutes * 60_000);
      await enqueue(tx, { type: "INVITATION_TIMEOUT", campaignId: inv.campaign_id, invitationId: inv.id, runAt: new Date(Date.now() + ms), dedupeKey: `timeout:${escalationId}` });
    } else if (inv.status === "ESCALATED" && decision === "CLOSE_DECLINED") {
      await tx`update invitations set status = 'DECLINED', outcome_reason = 'Closed by manager after escalation' where id = ${inv.id}`;
      if (!dnc) await queueCreatorEmail(tx, target, "DECLINE_ACK", inv.subject,
        isEvent ? eventTemplate("CLOSE_UNCLEAR", ebrief) : templateBody("CLOSE_UNCLEAR", brief, null), { allowAfterTerminal: true, idempotencyKey: `decision:${escalationId}` });
    }
    await tx`insert into negotiation_events (invitation_id, event_type, from_status, to_status, details)
      values (${inv.id}, ${`MANAGER_${decision}`}, ${inv.status}, (select status from invitations where id = ${inv.id}), ${JSON.stringify({ notes })}::text::jsonb)`;
    await audit(tx, { campaignId: inv.campaign_id, invitationId: inv.id, action: "escalation.decided", actor: decidedBy ?? "manager", details: { decision, notes } });
    return { ok: true };
  });
}
