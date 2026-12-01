/**
 * Deterministic negotiation rules. The AI only *interprets* a reply (Classification); this module alone decides
 * what happens and at what fee. Nothing here can produce a fee above maxFee.
 */
import type { Classification, Decision, NegotiationState } from "./types";
import { isTerminal } from "./types";

const OPT_OUT_RE =
  /\b(unsubscribe|do\s*not\s*(contact|email|e-mail|message|write)|don'?t\s*(contact|email|e-mail|message|write)|stop\s*(emailing|contacting|messaging|writing|sending)|remove\s*me\s*from|take\s*me\s*off|no\s*further\s*(contact|emails?|communication)|never\s*(contact|email)\s*me)\b/i;

/** Safety net that catches opt-outs even if the classifier misses them. */
export function looksLikeOptOut(text: string): boolean {
  return OPT_OUT_RE.test(text);
}

const VAGUE_ONLY_RE =
  /^\s*(hi|hello|hey|thanks|thank you|ok(ay)?|cool|great|nice|sure|interested|i'?m interested|sounds (good|great|interesting)|let me think( about it)?|will (think|get back)|maybe|possibly|noted|hmm+)[\s.!,]*$/i;

/** "interested", "sounds good", "let me think" are never fee acceptance. */
export function isVagueOnly(text: string): boolean {
  const t = text.trim();
  return t.length === 0 || VAGUE_ONLY_RE.test(t);
}

/** Extracts rupee-like amounts from free text, e.g. "₹12,000", "12k", "Rs 13000", "1.2 lakh". */
export function extractAmounts(text: string): number[] {
  const out: number[] = [];
  const re = /(₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{2,3})+|\d+(?:\.\d+)?)\s*(k|thousand|lakh|lac|l)?\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const currency = Boolean(m[1]);
    let n = Number(m[2].replace(/,/g, ""));
    const unit = (m[3] ?? "").toLowerCase();
    // A bare 4-digit 19xx/20xx with no currency or unit is a year ("15 December 2026", "15/12/2026"), not money.
    if (!currency && !unit && /^(19|20)\d{2}$/.test(m[2])) continue;
    if (unit === "k" || unit === "thousand") n *= 1000;
    else if (unit === "lakh" || unit === "lac" || unit === "l") n *= 100000;
    if (Number.isFinite(n) && n >= 500) out.push(Math.round(n * 100) / 100);
  }
  return out;
}

const money = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null);

export function decide(state: NegotiationState, c: Classification, messageText: string): Decision {
  // Opt-out beats everything, including terminal states.
  if (c.intent === "OPT_OUT" || looksLikeOptOut(messageText)) return { type: "OPT_OUT", next: "DECLINED", email: null };

  if (isTerminal(state.status) || state.status === "READY")
    return { type: "IGNORE", reason: `Invitation is ${state.status}; no automated action on new replies.`, next: null, email: null };

  if (c.intent === "OUT_OF_OFFICE") return { type: "IGNORE", reason: "Auto-reply / out of office.", next: null, email: null };

  // Commercial terms outside the brief: neither accept nor reject — the manager decides.
  if (c.intent === "ADDITIONAL_TERMS" || c.additional_terms.length > 0 || c.requires_escalation) {
    const terms = c.additional_terms.length ? c.additional_terms.join("; ") : c.escalation_reason ?? "terms not covered by the brief";
    return { type: "ESCALATE", category: "ADDITIONAL_TERMS", reason: `Creator requested terms outside the brief: ${terms}`, next: "ESCALATED", email: "HOLDING" };
  }

  if (state.inboundCount > state.maxInboundTurns)
    return { type: "ESCALATE", category: "TOO_MANY_TURNS", reason: `Conversation exceeded ${state.maxInboundTurns} creator replies without agreement.`, next: "ESCALATED", email: "HOLDING" };

  if (c.intent === "DECLINE") return { type: "CREATOR_DECLINED", next: "DECLINED", email: "DECLINE_ACK" };

  const unclear = (): Decision =>
    state.clarificationCount === 0
      ? { type: "ASK_CLARIFICATION", next: "CLARIFICATION", email: "CLARIFICATION" }
      : { type: "DECLINE_UNCLEAR", next: "DECLINED", email: "CLOSE_UNCLEAR" };

  const amounts = extractAmounts(messageText);
  const offer = state.currentOffer ?? state.standardFee;

  // A specific fee the creator has put forward (as a request or as "I agree to X").
  const handleFee = (fee: number, firm: boolean): Decision => {
    if (fee <= state.maxFee) {
      return firm
        ? { type: "CONFIRM", fee, next: "CONFIRMED", email: "CONFIRMATION" }
        : { type: "PROPOSE_FEE", fee, next: "AWAITING_RESPONSE", email: "PROPOSE_FEE" };
    }
    if (!state.maxCounterSent) return { type: "COUNTER_MAX", fee: state.maxFee, next: "NEGOTIATING", email: "COUNTER_MAX" };
    return { type: "DECLINE_OVER_MAX", requested: fee, next: "DECLINED", email: "DECLINE_OVER_MAX" };
  };

  if (c.intent === "ACCEPT") {
    if (!c.explicit_fee_acceptance || isVagueOnly(messageText)) return unclear();
    const agreed = money(c.agreed_fee) ?? offer;
    // If the AI claims a fee different from what is on the table, the creator must have written it.
    if (agreed !== offer && !amounts.some((a) => Math.abs(a - agreed) < 0.01)) return unclear();
    if (agreed === offer) {
      // Acceptance of the fee currently on the table, which is always <= maxFee.
      return { type: "CONFIRM", fee: Math.min(offer, state.maxFee), next: "CONFIRMED", email: "CONFIRMATION" };
    }
    return handleFee(agreed, true);
  }

  if (c.intent === "COUNTEROFFER") {
    const req = money(c.requested_fee);
    if (req === null) return unclear(); // "can you do better?" — ask them to name a fee
    if (!amounts.some((a) => Math.abs(a - req) < 0.01)) return unclear(); // fee must be in the creator's own words
    return handleFee(req, c.firm_commitment);
  }

  if (c.intent === "QUESTION") {
    if (state.questionCount < state.maxQuestions)
      return { type: "ANSWER_QUESTION", fee: offer, next: state.status === "CONTACTED" ? "AWAITING_RESPONSE" : state.status, email: "ANSWER_QUESTION" };
    return unclear();
  }

  return unclear(); // UNCLEAR, OTHER
}

/* ======================= Event RSVP rules (Guests + Event workbooks) ======================= */

export interface RsvpState {
  status: import("./types").InvitationStatus;
  vip: boolean;
  seatsLeft: number; // venue_capacity minus confirmed guests
  clarificationCount: number;
  questionCount: number;
  inboundCount: number;
  maxQuestions: number;
  maxInboundTurns: number;
}

export type RsvpDecision =
  | { type: "RSVP_YES"; next: "CONFIRMED"; email: "RSVP_CONFIRMED" }
  | { type: "RSVP_NO"; next: "DECLINED"; email: "RSVP_DECLINED" }
  | { type: "ASK_CLARIFICATION"; next: "CLARIFICATION"; email: "CLARIFICATION" }
  | { type: "DECLINE_UNCLEAR"; next: "DECLINED"; email: "CLOSE_UNCLEAR" }
  | { type: "ANSWER_QUESTION"; next: import("./types").InvitationStatus; email: "ANSWER_QUESTION" }
  | { type: "ESCALATE"; category: "AT_CAPACITY" | "SPECIAL_REQUEST" | "TOO_MANY_TURNS"; reason: string; next: "ESCALATED"; email: "HOLDING" }
  | { type: "OPT_OUT"; next: "DECLINED"; email: null }
  | { type: "IGNORE"; reason: string; next: null; email: null };

/**
 * Deterministic RSVP decisions. "Yes" confirms only while seats remain; once the venue is full the host decides.
 * Vague replies ("sounds fun", "maybe") are never a yes: one clarification, then declined.
 */
export function decideRsvp(state: RsvpState, c: import("./types").Classification, text: string): RsvpDecision {
  if (c.intent === "OPT_OUT" || looksLikeOptOut(text)) return { type: "OPT_OUT", next: "DECLINED", email: null };
  if (isTerminal(state.status) || state.status === "READY")
    return { type: "IGNORE", reason: `Invitation is ${state.status}; no automated action on new replies.`, next: null, email: null };
  if (c.intent === "OUT_OF_OFFICE") return { type: "IGNORE", reason: "Auto-reply / out of office.", next: null, email: null };
  if (c.intent === "ADDITIONAL_TERMS" || c.additional_terms.length > 0 || c.requires_escalation) {
    const what = c.additional_terms.length ? c.additional_terms.join("; ") : c.escalation_reason ?? "a request the invitation doesn't cover";
    return { type: "ESCALATE", category: "SPECIAL_REQUEST", reason: `Guest asked for something the invitation doesn't cover: ${what}`, next: "ESCALATED", email: "HOLDING" };
  }
  if (state.inboundCount > state.maxInboundTurns)
    return { type: "ESCALATE", category: "TOO_MANY_TURNS", reason: `Conversation exceeded ${state.maxInboundTurns} replies without a clear RSVP.`, next: "ESCALATED", email: "HOLDING" };
  if (c.intent === "DECLINE") return { type: "RSVP_NO", next: "DECLINED", email: "RSVP_DECLINED" };

  const unclear = (): RsvpDecision => state.clarificationCount === 0
    ? { type: "ASK_CLARIFICATION", next: "CLARIFICATION", email: "CLARIFICATION" }
    : { type: "DECLINE_UNCLEAR", next: "DECLINED", email: "CLOSE_UNCLEAR" };

  if (c.intent === "ACCEPT") {
    if (!c.explicit_fee_acceptance || isVagueOnly(text)) return unclear();
    if (state.seatsLeft > 0) return { type: "RSVP_YES", next: "CONFIRMED", email: "RSVP_CONFIRMED" };
    return { type: "ESCALATE", category: "AT_CAPACITY", next: "ESCALATED", email: "HOLDING",
      reason: `${state.vip ? "VIP guest" : "Guest"} accepted, but the venue is already at capacity.` };
  }
  if (c.intent === "QUESTION") {
    if (state.questionCount < state.maxQuestions) return { type: "ANSWER_QUESTION", next: state.status === "CONTACTED" ? "AWAITING_RESPONSE" : state.status, email: "ANSWER_QUESTION" };
    return unclear();
  }
  return unclear(); // UNCLEAR, OTHER, COUNTEROFFER (no fees in an RSVP)
}
