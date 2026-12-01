export const INVITATION_STATUSES = [
  "READY", "CONTACTED", "NEGOTIATING", "AWAITING_RESPONSE", "CLARIFICATION",
  "CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED",
] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const TERMINAL_STATUSES: InvitationStatus[] = ["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"];
export const isTerminal = (s: InvitationStatus) => TERMINAL_STATUSES.includes(s);

/** Mirrors invitation_transition_allowed() in the database. */
export function transitionAllowed(from: InvitationStatus, to: InvitationStatus): boolean {
  if (from === to) return true;
  const g: Record<InvitationStatus, InvitationStatus[]> = {
    READY: ["CONTACTED", "DECLINED", "ESCALATED", "NO_RESPONSE"],
    CONTACTED: ["NEGOTIATING", "AWAITING_RESPONSE", "CLARIFICATION", "CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"],
    NEGOTIATING: ["AWAITING_RESPONSE", "CLARIFICATION", "CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"],
    AWAITING_RESPONSE: ["NEGOTIATING", "CLARIFICATION", "CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"],
    CLARIFICATION: ["NEGOTIATING", "AWAITING_RESPONSE", "CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"],
    ESCALATED: ["AWAITING_RESPONSE", "DECLINED"],
    CONFIRMED: [], DECLINED: [], NO_RESPONSE: [],
  };
  return g[from].includes(to);
}

export const INTENTS = [
  "ACCEPT", "COUNTEROFFER", "DECLINE", "UNCLEAR", "ADDITIONAL_TERMS", "OPT_OUT", "OUT_OF_OFFICE", "QUESTION", "OTHER",
] as const;
export type Intent = (typeof INTENTS)[number];

/** Structured output from the AI classifier, after server-side validation. Untrusted until decide() runs. */
export interface Classification {
  intent: Intent;
  requested_fee: number | null;
  agreed_fee: number | null;
  explicit_fee_acceptance: boolean;
  firm_commitment: boolean;
  additional_terms: string[];
  requires_escalation: boolean;
  escalation_reason: string | null;
  confidence: number;
  reasoning_summary: string;
  creator_question: string | null;
}

export interface NegotiationState {
  status: InvitationStatus;
  standardFee: number;
  maxFee: number;
  currentOffer: number | null;
  maxCounterSent: boolean;
  clarificationCount: number;
  questionCount: number;
  inboundCount: number; // including the message being processed
  maxQuestions: number;
  maxInboundTurns: number;
}

export type Decision =
  | { type: "CONFIRM"; fee: number; next: "CONFIRMED"; email: "CONFIRMATION" }
  | { type: "PROPOSE_FEE"; fee: number; next: "AWAITING_RESPONSE"; email: "PROPOSE_FEE" }
  | { type: "COUNTER_MAX"; fee: number; next: "NEGOTIATING"; email: "COUNTER_MAX" }
  | { type: "DECLINE_OVER_MAX"; requested: number | null; next: "DECLINED"; email: "DECLINE_OVER_MAX" }
  | { type: "CREATOR_DECLINED"; next: "DECLINED"; email: "DECLINE_ACK" }
  | { type: "ASK_CLARIFICATION"; next: "CLARIFICATION"; email: "CLARIFICATION" }
  | { type: "DECLINE_UNCLEAR"; next: "DECLINED"; email: "CLOSE_UNCLEAR" }
  | { type: "ANSWER_QUESTION"; fee: number; next: InvitationStatus; email: "ANSWER_QUESTION" }
  | { type: "ESCALATE"; category: "ADDITIONAL_TERMS" | "UNEXPECTED_SENDER" | "TOO_MANY_TURNS" | "AI_UNAVAILABLE" | "OTHER"; reason: string; next: "ESCALATED"; email: "HOLDING" | null }
  | { type: "OPT_OUT"; next: "DECLINED"; email: null }
  | { type: "IGNORE"; reason: string; next: null; email: null };
