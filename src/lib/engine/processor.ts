import "server-only";
import { db } from "@/lib/db";
import { AiUnavailableError, classifyReply, classifyRsvp, draftCreatorEmail } from "@/lib/negotiation/ai";
import { creatorSubject, eventTemplate, type BriefContext, type CreatorEmailKind, type EventBrief, type EventEmailKind } from "@/lib/negotiation/compose";
import { decide, decideRsvp, looksLikeOptOut, type RsvpDecision } from "@/lib/negotiation/engine";
import { isTerminal, transitionAllowed, type Classification, type Decision, type InvitationStatus } from "@/lib/negotiation/types";
import { acquireLease, audit, cancelInvitationJobs, enqueue, getSettings, InvitationBusy, releaseLease } from "./queue";
export { InvitationBusy };
import { createEscalation } from "./escalations";
import { queueCreatorEmail } from "./outbound";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sql = any;


const iso = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

export async function loadInvitation(sql: Sql, id: string) {
  const [inv] = await sql`select i.*, c.name as creator_name, c.email as creator_email, c.creator_ref, cp.status as campaign_status, cp.cutoff_at,
      cp.kind as campaign_kind, cp.venue_capacity, cp.name as cp_name
    from invitations i join creators c on c.id = i.creator_id join campaigns cp on cp.id = i.campaign_id where i.id = ${id}`;
  return inv;
}

export function eventBriefFor(inv: any, campaign: { name: string; cutoff_at: Date | string | null }, senderName: string): EventBrief {
  return { inviteCode: inv.invite_code, guestName: inv.creator_name, eventName: inv.campaign_name ?? campaign.name,
    rsvpBy: campaign.cutoff_at ? new Date(campaign.cutoff_at) : null, senderName };
}

export function briefFor(inv: any, senderName: string): BriefContext {
  return {
    inviteCode: inv.invite_code, creatorName: inv.creator_name, campaign: inv.campaign_name, product: inv.product,
    deliverables: inv.deliverables, postingDeadline: iso(inv.posting_deadline), senderName,
  };
}

async function addDoNotContact(tx: Sql, email: string, invitationId: string, campaignId: string) {
  const e = email.trim().toLowerCase();
  await tx`insert into do_not_contact (email_normalized, reason, source_invitation_id) values (${e}, 'Creator asked not to be contacted', ${invitationId})
    on conflict (email_normalized) do nothing`;
  // Stop everything to this address, in every campaign.
  await tx`update email_messages set status = 'CANCELLED', error = 'Recipient opted out'
    where direction = 'OUTBOUND' and status in ('QUEUED','FAILED') and ${e} = any(select lower(x) from unnest(to_emails) x)`;
  const others = await tx`select i.id, i.status, i.campaign_id from invitations i join creators c on c.id = i.creator_id
    where c.email_normalized = ${e} and i.status in ('READY','CONTACTED','NEGOTIATING','AWAITING_RESPONSE','CLARIFICATION')`;
  for (const o of others) {
    await tx`update invitations set status = 'DECLINED', outcome_reason = 'Creator opted out of all contact', next_action = null, next_action_at = null where id = ${o.id}`;
    await cancelInvitationJobs(tx, o.id);
    await tx`insert into negotiation_events (invitation_id, event_type, from_status, to_status, details)
      values (${o.id}, 'OPT_OUT', ${o.status}, 'DECLINED', '{}'::jsonb)`;
    await enqueue(tx, { type: "FINALIZE_CAMPAIGN", campaignId: o.campaign_id, dedupeKey: `finalize:${o.campaign_id}:${Date.now()}:${o.id}` });
  }
  await audit(tx, { campaignId, invitationId, action: "creator.opted_out", details: { email: e, invitations_closed: others.length } });
}

const DECISION_REQUIRED: Record<string, string> = {
  ADDITIONAL_TERMS: "Decide whether Glowleaf will grant the requested terms. Approve to continue the deal on those terms, reject to continue at the original brief, or close the invitation.",
  TOO_MANY_TURNS: "Review the conversation and decide whether to continue manually or close the invitation.",
  AI_UNAVAILABLE: "The reply could not be interpreted automatically. Read it and decide how to proceed.",
  OTHER: "Review the conversation and decide how to proceed.",
};

/** Processes one inbound creator email: classify (AI) -> decide (rules) -> persist + respond. */
export async function processInbound(messageId: string, opts: { forceEscalateReason?: string } = {}): Promise<string> {
  const sql = db();
  const [msg] = await sql`select * from email_messages where id = ${messageId}`;
  if (!msg || msg.direction !== "INBOUND" || msg.status !== "RECEIVED" || !msg.invitation_id) return "noop";

  const lease = await acquireLease(msg.invitation_id);
  if (!lease) throw new InvitationBusy(msg.invitation_id);
  try {
    // Process replies to the same invitation strictly in arrival order.
    const [earlier] = await sql`select id from email_messages where invitation_id = ${msg.invitation_id} and direction = 'INBOUND'
      and status = 'RECEIVED' and received_at < ${msg.received_at} and id <> ${msg.id} limit 1`;
    if (earlier) throw new InvitationBusy("earlier reply pending");

    const settings = await getSettings();
    const inv = await loadInvitation(sql, msg.invitation_id);
    const markProcessed = async (tx: Sql, status: "PROCESSED" | "IGNORED", classification: unknown, note?: string) =>
      tx`update email_messages set status = ${status}, processed_at = now(), classification = ${classification ? JSON.stringify(classification) : null}::text::jsonb,
        error = ${note ?? null} where id = ${messageId}`;

    // ---- bounces ----
    if (msg.kind === "BOUNCE") {
      await sql.begin(async (tx: Sql) => {
        await tx`update email_messages set status = 'BOUNCED', error = 'Bounce notification received'
          where invitation_id = ${inv.id} and direction = 'OUTBOUND' and kind <> 'ESCALATION' and kind <> 'SUMMARY' and status = 'ACCEPTED'
          and sent_at = (select max(sent_at) from email_messages where invitation_id = ${inv.id} and direction = 'OUTBOUND' and kind not in ('ESCALATION','SUMMARY'))`;
        await markProcessed(tx, "PROCESSED", { intent: "BOUNCE" });
        if (!isTerminal(inv.status))
          await createEscalation(tx, inv.id, { category: "DELIVERY_FAILURE", reason: "The creator's mail server rejected our email (bounce).",
            decisionRequired: "Verify the creator's email address and reach out another way, or close the invitation.", creatorMessage: msg.body_clean, inboundMessageId: messageId });
      });
      return "bounce";
    }

    // ---- auto-replies don't count as a response ----
    if (msg.kind === "AUTO_REPLY") {
      await markProcessed(sql, "IGNORED", { intent: "OUT_OF_OFFICE" }, "Automatic reply");
      return "auto-reply";
    }

    // ---- duplicate content (creator sent the same email twice) ----
    const [dup] = await sql`select id from email_messages where invitation_id = ${inv.id} and direction = 'INBOUND' and id <> ${messageId}
      and body_hash = ${msg.body_hash} and status = 'PROCESSED'`;
    if (dup) {
      await markProcessed(sql, "IGNORED", null, `Duplicate of an already processed message (${dup.id})`);
      await audit(sql, { campaignId: inv.campaign_id, invitationId: inv.id, action: "email.duplicate_ignored", details: { message_id: messageId } });
      return "duplicate";
    }

    const text: string = msg.body_clean || msg.body_text || "";
    const state = {
      status: inv.status as InvitationStatus, standardFee: Number(inv.standard_fee), maxFee: Number(inv.max_fee),
      currentOffer: inv.current_offer === null ? null : Number(inv.current_offer), maxCounterSent: inv.max_counter_sent,
      clarificationCount: inv.clarification_count, questionCount: inv.question_count, inboundCount: inv.inbound_count + 1,
      maxQuestions: settings.max_questions_answered, maxInboundTurns: settings.max_inbound_turns,
    };

    // ---- late replies on closed invitations: record, honour opt-outs, never re-open ----
    if (isTerminal(state.status)) {
      const optOut = looksLikeOptOut(text);
      await sql.begin(async (tx: Sql) => {
        if (optOut) await addDoNotContact(tx, inv.creator_email, inv.id, inv.campaign_id);
        await markProcessed(tx, "PROCESSED", { intent: optOut ? "OPT_OUT" : "LATE_REPLY" }, `Reply after invitation was ${state.status}; no automated response.`);
        await audit(tx, { campaignId: inv.campaign_id, invitationId: inv.id, action: "email.late_reply", details: { status: state.status, opt_out: optOut } });
      });
      return "late";
    }

    if (inv.campaign_kind === "EVENT") return await processRsvp(sql, inv, msg, text, state, settings, markProcessed, opts);

    // ---- interpret (AI) ----
    const [lastOut] = await sql`select body_text from email_messages where invitation_id = ${inv.id} and direction = 'OUTBOUND'
      and status = 'ACCEPTED' and kind not in ('ESCALATION','SUMMARY') order by sent_at desc limit 1`;
    const brief = briefFor(inv, settings.sender_display_name);
    let classification: Classification;
    let decision: Decision;
    if (opts.forceEscalateReason) {
      classification = { intent: "OTHER", requested_fee: null, agreed_fee: null, explicit_fee_acceptance: false, firm_commitment: false, additional_terms: [],
        requires_escalation: true, escalation_reason: opts.forceEscalateReason, confidence: 0, reasoning_summary: opts.forceEscalateReason, creator_question: null };
      decision = looksLikeOptOut(text) ? { type: "OPT_OUT", next: "DECLINED", email: null }
        : { type: "ESCALATE", category: "AI_UNAVAILABLE", reason: opts.forceEscalateReason, next: "ESCALATED", email: null };
    } else {
      classification = await classifyReply({ creatorEmail: text, currentOffer: state.currentOffer ?? state.standardFee, lastOutbound: lastOut?.body_text ?? null, brief });
      // ---- decide (deterministic rules) ----
      decision = decide(state, classification, text);
    }
    if (decision.next && !transitionAllowed(state.status, decision.next)) throw new Error(`Rule engine produced illegal transition ${state.status} -> ${decision.next}`);

    // ---- draft the reply (AI, validated; template fallback) ----
    let draft: { body: string; source: string; rejection?: string } | null = null;
    const emailKind = decision.email as CreatorEmailKind | null;
    const holding = emailKind === "HOLDING" && !settings.send_holding_reply_on_escalation ? null : emailKind;
    if (holding) {
      const fee = "fee" in decision ? decision.fee : decision.type === "ASK_CLARIFICATION" ? (state.currentOffer ?? state.standardFee) : null;
      draft = await draftCreatorEmail(holding, brief, fee, {
        creatorMessage: text, question: classification.creator_question,
        secrets: [state.maxFee, state.standardFee].filter((x) => x !== fee),
      });
    }

    // ---- persist atomically ----
    await sql.begin(async (tx: Sql) => {
      const [cur] = await tx`select status, version from invitations where id = ${inv.id} for update`;
      if (cur.status !== inv.status) throw new InvitationBusy("state changed during processing");
      const base = { from_status: state.status, classification, decision: decision.type, draft_source: draft?.source, draft_rejection: draft?.rejection };

      await tx`update invitations set inbound_count = inbound_count + 1 where id = ${inv.id}`;
      // any genuine reply cancels the pending reminder (auto-replies / ignored messages do not)
      if (decision.type !== "IGNORE") await cancelInvitationJobs(tx, inv.id, ["SEND_REMINDER"]);

      switch (decision.type) {
        case "CONFIRM":
          await tx`update invitations set status = 'CONFIRMED', agreed_fee = ${decision.fee}, current_offer = ${decision.fee},
            outcome_reason = 'Creator explicitly agreed to the fee', next_action = null, next_action_at = null where id = ${inv.id}`;
          break;
        case "PROPOSE_FEE":
          await tx`update invitations set status = 'AWAITING_RESPONSE', current_offer = ${decision.fee}, negotiation_attempts = negotiation_attempts + 1,
            next_action = 'AWAIT_EXPLICIT_CONFIRMATION' where id = ${inv.id}`;
          break;
        case "COUNTER_MAX":
          await tx`update invitations set status = 'NEGOTIATING', current_offer = ${decision.fee}, max_counter_sent = true,
            negotiation_attempts = negotiation_attempts + 1, next_action = 'AWAIT_COUNTER_RESPONSE' where id = ${inv.id}`;
          break;
        case "DECLINE_OVER_MAX":
          await tx`update invitations set status = 'DECLINED', outcome_reason = ${`Creator insisted on a fee above the approved maximum${decision.requested ? ` (${decision.requested})` : ""}`},
            next_action = null, next_action_at = null where id = ${inv.id}`;
          break;
        case "CREATOR_DECLINED":
          await tx`update invitations set status = 'DECLINED', outcome_reason = 'Creator declined', next_action = null, next_action_at = null where id = ${inv.id}`;
          break;
        case "ASK_CLARIFICATION":
          await tx`update invitations set status = 'CLARIFICATION', clarification_count = clarification_count + 1, next_action = 'AWAIT_CLARIFICATION' where id = ${inv.id}`;
          break;
        case "DECLINE_UNCLEAR":
          await tx`update invitations set status = 'DECLINED', outcome_reason = 'Reply still unclear after one clarification', next_action = null, next_action_at = null where id = ${inv.id}`;
          break;
        case "ANSWER_QUESTION":
          await tx`update invitations set status = ${decision.next}, question_count = question_count + 1, next_action = 'AWAIT_CONFIRMATION' where id = ${inv.id}`;
          break;
        case "OPT_OUT":
          await tx`update invitations set status = 'DECLINED', outcome_reason = 'Creator asked not to be contacted again', next_action = null, next_action_at = null where id = ${inv.id}`;
          await addDoNotContact(tx, inv.creator_email, inv.id, inv.campaign_id);
          break;
        case "ESCALATE":
          // createEscalation moves the invitation to ESCALATED and queues the separate manager email
          await createEscalation(tx, inv.id, {
            category: decision.category, reason: decision.reason, creatorMessage: text, inboundMessageId: messageId,
            ai: { intent: classification.intent, additional_terms: classification.additional_terms, requested_fee: classification.requested_fee, summary: classification.reasoning_summary },
            decisionRequired: DECISION_REQUIRED[decision.category] ?? DECISION_REQUIRED.OTHER,
          });
          break;
        case "IGNORE":
          break;
      }

      if (draft && decision.next) {
        const closing = ["CONFIRMED", "DECLINED", "ESCALATED"].includes(decision.next);
        await queueCreatorEmail(tx, { id: inv.id, campaign_id: inv.campaign_id, subject: inv.subject, creator_email: inv.creator_email },
          emailKind!, inv.subject ?? creatorSubject(brief), draft.body, { allowAfterTerminal: closing, idempotencyKey: `reply:${messageId}` });
      }

      await tx`insert into negotiation_events (invitation_id, inbound_message_id, event_type, from_status, to_status, fee, details)
        values (${inv.id}, ${messageId}, ${decision.type}, ${state.status}, ${decision.next ?? state.status},
          ${"fee" in decision ? decision.fee : null}, ${JSON.stringify(base)}::text::jsonb)`;
      await markProcessed(tx, decision.type === "IGNORE" ? "IGNORED" : "PROCESSED", { ...classification, decision: decision.type });
      await audit(tx, { campaignId: inv.campaign_id, invitationId: inv.id, action: "agent.decision",
        details: { intent: classification.intent, decision: decision.type, from: state.status, to: decision.next, fee: "fee" in decision ? decision.fee : null } });
      if (decision.next && isTerminal(decision.next as InvitationStatus))
        await enqueue(tx, { type: "FINALIZE_CAMPAIGN", campaignId: inv.campaign_id, dedupeKey: `finalize:${inv.campaign_id}:${messageId}` });
    });
    return decision.type;
  } finally {
    await releaseLease(msg.invitation_id, lease);
  }
}

export { AiUnavailableError };


const RSVP_DECISION_REQUIRED: Record<string, string> = {
  AT_CAPACITY: "The venue is full. Decide whether to make room for this guest (approve) or tell them the event is at capacity (close).",
  SPECIAL_REQUEST: "Decide whether to grant the guest's request. Approve to confirm on that basis, decline the request to keep the original invitation, or close the RSVP.",
  TOO_MANY_TURNS: "Review the conversation and decide whether to follow up personally or close the RSVP.",
  AI_UNAVAILABLE: "The reply could not be interpreted automatically. Read it and decide how to proceed.",
};

/** Event RSVP turn: classify (AI) → decideRsvp (rules, capacity-aware) → persist + reply. */
async function processRsvp(sql: Sql, inv: any, msg: any, text: string, state: any, settings: any,
  markProcessed: (tx: Sql, status: "PROCESSED" | "IGNORED", classification: unknown, note?: string) => Promise<unknown>,
  opts: { forceEscalateReason?: string }): Promise<string> {
  const messageId = msg.id as string;
  const [lastOut] = await sql`select body_text from email_messages where invitation_id = ${inv.id} and direction = 'OUTBOUND'
    and status = 'ACCEPTED' and kind not in ('ESCALATION','SUMMARY','HOST_NOTICE') order by sent_at desc limit 1`;
  const [{ confirmed }] = await sql`select count(*)::int as confirmed from invitations where campaign_id = ${inv.campaign_id} and status = 'CONFIRMED'`;
  const rstate = { status: state.status, vip: Boolean(inv.vip), seatsLeft: Number(inv.venue_capacity ?? 0) - confirmed,
    clarificationCount: state.clarificationCount, questionCount: state.questionCount, inboundCount: state.inboundCount,
    maxQuestions: state.maxQuestions, maxInboundTurns: state.maxInboundTurns };

  let classification: Classification;
  let decision: RsvpDecision | { type: "ESCALATE"; category: "AI_UNAVAILABLE"; reason: string; next: "ESCALATED"; email: null };
  if (opts.forceEscalateReason) {
    classification = { intent: "OTHER", requested_fee: null, agreed_fee: null, explicit_fee_acceptance: false, firm_commitment: false, additional_terms: [],
      requires_escalation: true, escalation_reason: opts.forceEscalateReason, confidence: 0, reasoning_summary: opts.forceEscalateReason, creator_question: null };
    decision = looksLikeOptOut(text) ? { type: "OPT_OUT", next: "DECLINED", email: null }
      : { type: "ESCALATE", category: "AI_UNAVAILABLE", reason: opts.forceEscalateReason, next: "ESCALATED", email: null };
  } else {
    classification = await classifyRsvp({ guestEmail: text, eventName: inv.campaign_name, lastOutbound: lastOut?.body_text ?? null });
    decision = decideRsvp(rstate, classification, text);
  }
  const brief = eventBriefFor(inv, { name: inv.cp_name, cutoff_at: inv.cutoff_at }, settings.sender_display_name);
  const target = { id: inv.id, campaign_id: inv.campaign_id, subject: inv.subject, creator_email: inv.creator_email };

  await sql.begin(async (tx: Sql) => {
    // Lock the campaign so concurrent "yes" replies can never over-fill the venue.
    const [camp] = await tx`select venue_capacity from campaigns where id = ${inv.campaign_id} for update`;
    const [cur] = await tx`select status from invitations where id = ${inv.id} for update`;
    if (cur.status !== inv.status) throw new InvitationBusy("state changed during processing");
    if (decision.type === "RSVP_YES") {
      const [{ n }] = await tx`select count(*)::int as n from invitations where campaign_id = ${inv.campaign_id} and status = 'CONFIRMED'`;
      if (n >= Number(camp.venue_capacity ?? 0))
        decision = { type: "ESCALATE", category: "AT_CAPACITY", next: "ESCALATED", email: "HOLDING", reason: `${inv.vip ? "VIP guest" : "Guest"} accepted, but the venue is already at capacity.` };
    }
    await tx`update invitations set inbound_count = inbound_count + 1 where id = ${inv.id}`;
    if (decision.type !== "IGNORE") await cancelInvitationJobs(tx, inv.id, ["SEND_REMINDER"]);

    switch (decision.type) {
      case "RSVP_YES":
        await tx`update invitations set status = 'CONFIRMED', outcome_reason = 'Guest confirmed attendance', next_action = null, next_action_at = null where id = ${inv.id}`; break;
      case "RSVP_NO":
        await tx`update invitations set status = 'DECLINED', outcome_reason = 'Guest declined', next_action = null, next_action_at = null where id = ${inv.id}`; break;
      case "ASK_CLARIFICATION":
        await tx`update invitations set status = 'CLARIFICATION', clarification_count = clarification_count + 1, next_action = 'AWAIT_CLARIFICATION' where id = ${inv.id}`; break;
      case "DECLINE_UNCLEAR":
        await tx`update invitations set status = 'DECLINED', outcome_reason = 'RSVP still unclear after one clarification', next_action = null, next_action_at = null where id = ${inv.id}`; break;
      case "ANSWER_QUESTION": {
        await tx`update invitations set status = ${decision.next}, question_count = question_count + 1, next_action = 'AWAIT_RSVP' where id = ${inv.id}`;
        // Actually pass the question to the host, as the reply to the guest says.
        const [hm] = await tx`insert into email_messages (campaign_id, invitation_id, direction, kind, status, to_emails, subject, body_text, idempotency_key, allow_after_terminal)
          values (${inv.campaign_id}, ${inv.id}, 'OUTBOUND', 'HOST_NOTICE', 'QUEUED', ${[inv.manager_email]}, ${`QUESTION [${inv.invite_code}]`},
            ${`${inv.creator_name} (${inv.creator_email}) asked about ${inv.campaign_name}:\n\n> ${(classification.creator_question ?? text).split("\n").join("\n> ")}\n\nPlease reply to them directly.`},
            ${`hostq:${messageId}`}, true) returning id`;
        await enqueue(tx, { type: "SEND_EMAIL", campaignId: inv.campaign_id, invitationId: inv.id, messageId: hm.id, dedupeKey: `send:${hm.id}`, maxAttempts: 20 });
        break;
      }
      case "OPT_OUT":
        await tx`update invitations set status = 'DECLINED', outcome_reason = 'Guest asked not to be contacted again', next_action = null, next_action_at = null where id = ${inv.id}`;
        await addDoNotContact(tx, inv.creator_email, inv.id, inv.campaign_id);
        break;
      case "ESCALATE":
        await createEscalation(tx, inv.id, { category: decision.category, reason: decision.reason, creatorMessage: text, inboundMessageId: messageId,
          ai: { intent: classification.intent, additional_terms: classification.additional_terms, summary: classification.reasoning_summary },
          decisionRequired: RSVP_DECISION_REQUIRED[decision.category] ?? RSVP_DECISION_REQUIRED.TOO_MANY_TURNS });
        break;
      case "IGNORE": break;
    }
    if (decision.email && decision.next) {
      const closing = ["CONFIRMED", "DECLINED", "ESCALATED"].includes(decision.next);
      await queueCreatorEmail(tx, target, decision.email, inv.subject, eventTemplate(decision.email as EventEmailKind, brief),
        { allowAfterTerminal: closing, idempotencyKey: `reply:${messageId}` });
    }
    await tx`insert into negotiation_events (invitation_id, inbound_message_id, event_type, from_status, to_status, details)
      values (${inv.id}, ${messageId}, ${decision.type}, ${state.status}, ${decision.next ?? state.status},
        ${JSON.stringify({ classification, decision: decision.type, seats_left: rstate.seatsLeft })}::text::jsonb)`;
    await markProcessed(tx, decision.type === "IGNORE" ? "IGNORED" : "PROCESSED", { ...classification, decision: decision.type });
    await audit(tx, { campaignId: inv.campaign_id, invitationId: inv.id, action: "agent.decision",
      details: { intent: classification.intent, decision: decision.type, from: state.status, to: decision.next, rsvp: true } });
    if (decision.next && isTerminal(decision.next as InvitationStatus))
      await enqueue(tx, { type: "FINALIZE_CAMPAIGN", campaignId: inv.campaign_id, dedupeKey: `finalize:${inv.campaign_id}:${messageId}` });
  });
  return decision.type;
}
