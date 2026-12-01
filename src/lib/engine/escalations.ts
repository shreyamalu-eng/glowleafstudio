import "server-only";
import { env } from "@/lib/env";
import { escalationSubject, formatINR, formatDeadline } from "@/lib/negotiation/compose";
import { audit, cancelInvitationJobs, enqueue } from "./queue";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sql = any;

export type EscalationCategory = "ADDITIONAL_TERMS" | "DELIVERY_FAILURE" | "UNEXPECTED_SENDER" | "TOO_MANY_TURNS" | "AI_UNAVAILABLE" | "AT_CAPACITY" | "SPECIAL_REQUEST" | "OTHER";

/** Creates the escalation, moves the invitation to ESCALATED, and queues the separate manager email. Runs inside a transaction. */
export async function createEscalation(tx: Sql, invitationId: string, e: {
  category: EscalationCategory; reason: string; decisionRequired: string; creatorMessage?: string | null;
  ai?: Record<string, unknown> | null; inboundMessageId?: string | null;
}) {
  const [inv] = await tx`
    select i.*, c.name as creator_name, c.email as creator_email, c.creator_ref, cp.kind as campaign_kind, cp.venue_capacity,
      (select count(*)::int from invitations x where x.campaign_id = i.campaign_id and x.status = 'CONFIRMED') as confirmed_count
    from invitations i join creators c on c.id = i.creator_id join campaigns cp on cp.id = i.campaign_id
    where i.id = ${invitationId} for update`;
  if (!inv) return null;
  if (inv.status !== "ESCALATED") await tx`update invitations set status = 'ESCALATED', outcome_reason = ${e.reason.slice(0, 500)},
    next_action = 'MANAGER_DECISION', next_action_at = null where id = ${invitationId}`;
  await cancelInvitationJobs(tx, invitationId);

  const [esc] = await tx`
    insert into escalations (invitation_id, campaign_id, inbound_message_id, reason, category, creator_message, ai_interpretation, decision_required)
    values (${invitationId}, ${inv.campaign_id}, ${e.inboundMessageId ?? null}, ${e.reason}, ${e.category}, ${e.creatorMessage ?? null},
            ${e.ai ? JSON.stringify(e.ai) : null}::text::jsonb, ${e.decisionRequired})
    on conflict (invitation_id) where status = 'OPEN' do nothing
    returning id`;
  if (!esc) return null; // already an open escalation for this invitation

  const history = await tx`select direction, kind, body_clean, body_text, coalesce(sent_at, received_at, created_at) as at
    from email_messages where invitation_id = ${invitationId} and kind not in ('ESCALATION','SUMMARY') and status in ('ACCEPTED','RECEIVED','PROCESSED')
    order by coalesce(sent_at, received_at, created_at)`;
  const summaryLines = history.slice(-8).map((h: any) => {
    const who = h.direction === "INBOUND" ? "Creator" : "Glowleaf";
    const text = String(h.body_clean ?? h.body_text ?? "").replace(/\s+/g, " ").trim();
    return `- ${who} (${h.kind.toLowerCase().replace(/_/g, " ")}): ${text.slice(0, 220)}${text.length > 220 ? "…" : ""}`;
  });
  const feeDiscussion = inv.agreed_fee ? `Agreed ${formatINR(Number(inv.agreed_fee))}` :
    inv.current_offer ? `Current offer on the table: ${formatINR(Number(inv.current_offer))}${inv.max_counter_sent ? " (maximum counteroffer already made)" : ""}` : "No fee discussed yet";
  const link = `${env.appUrl()}/escalations/${esc.id}`;
  const isEvent = inv.campaign_kind === "EVENT";
  const commercial = isEvent
    ? [`Guest: ${inv.creator_name} (${inv.creator_ref}, ${inv.creator_email})${inv.vip ? " · VIP" : ""}`, `Event: ${inv.campaign_name}`,
       `Venue capacity: ${inv.venue_capacity ?? "-"} · confirmed so far: ${inv.confirmed_count}`]
    : null;
  const body = isEvent ? [
    `An RSVP needs your decision. Automated replies to this guest are paused until you decide.`,
    ``, `Invite ID: ${inv.invite_code}`, ...commercial!, ``, `Reason for escalation: ${e.reason}`, ``,
    `Guest's message:`, e.creatorMessage ? e.creatorMessage.split("\n").map((l) => `> ${l}`).join("\n") : "(no message)", ``,
    `Conversation summary:`, ...(summaryLines.length ? summaryLines : ["- No messages exchanged yet"]), ``,
    `Decision required: ${e.decisionRequired}`, ``, `Review and decide: ${link}`,
  ].join("\n") : [
    `An invitation needs your decision. Automated negotiation for this creator is paused until you decide.`,
    ``,
    `Invite ID: ${inv.invite_code}`,
    `Creator: ${inv.creator_name} (${inv.creator_ref}, ${inv.creator_email})`,
    `Campaign: ${inv.campaign_name}`,
    `Product: ${inv.product ?? inv.campaign_name}`,
    `Deliverables: ${inv.deliverables}`,
    `Posting deadline: ${formatDeadline(String(inv.posting_deadline instanceof Date ? inv.posting_deadline.toISOString().slice(0, 10) : inv.posting_deadline))}`,
    `Standard fee: ${formatINR(Number(inv.standard_fee))}`,
    `Maximum approved fee: ${formatINR(Number(inv.max_fee))}`,
    `Current fee discussion: ${feeDiscussion}`,
    ``,
    `Reason for escalation: ${e.reason}`,
    ``,
    `Creator's original request:`,
    e.creatorMessage ? e.creatorMessage.split("\n").map((l) => `> ${l}`).join("\n") : "(no creator message)",
    ``,
    `Conversation summary:`,
    ...(summaryLines.length ? summaryLines : ["- No messages exchanged yet"]),
    ``,
    `Decision required: ${e.decisionRequired}`,
    ``,
    `Review and decide: ${link}`,
  ].join("\n");

  const [msg] = await tx`
    insert into email_messages (campaign_id, invitation_id, direction, kind, status, to_emails, subject, body_text, idempotency_key, allow_after_terminal)
    values (${inv.campaign_id}, ${invitationId}, 'OUTBOUND', 'ESCALATION', 'QUEUED', ${[inv.manager_email]}, ${escalationSubject(inv.invite_code)},
            ${body}, ${`escalation:${esc.id}`}, true)
    returning id`;
  await tx`update escalations set email_message_id = ${msg.id} where id = ${esc.id}`;
  await enqueue(tx, { type: "SEND_EMAIL", campaignId: inv.campaign_id, invitationId, messageId: msg.id, dedupeKey: `send:${msg.id}`, maxAttempts: 20 });
  await tx`insert into negotiation_events (invitation_id, inbound_message_id, event_type, from_status, to_status, details)
    values (${invitationId}, ${e.inboundMessageId ?? null}, 'ESCALATED', ${inv.status}, 'ESCALATED', ${JSON.stringify({ category: e.category, reason: e.reason })}::text::jsonb)`;
  await audit(tx, { campaignId: inv.campaign_id, invitationId, action: "invitation.escalated", details: { category: e.category, reason: e.reason, escalation_id: esc.id } });
  await enqueue(tx, { type: "FINALIZE_CAMPAIGN", campaignId: inv.campaign_id, dedupeKey: `finalize:${inv.campaign_id}:${Date.now()}` });
  return esc.id as string;
}
