/** TEST-ONLY deterministic stand-in for the Anthropic classifier, keyed on phrases in the test replies. */
import type { Classification } from "@/lib/negotiation/types";

export function fakeClassify(text: string, currentOffer: number): Classification {
  const base: Classification = { intent: "UNCLEAR", requested_fee: null, agreed_fee: null, explicit_fee_acceptance: false, firm_commitment: false,
    additional_terms: [], requires_escalation: false, escalation_reason: null, confidence: 0.9, reasoning_summary: "test", creator_question: null };
  const t = text.toLowerCase();
  const num = (s: string) => { const m = s.match(/(\d{1,3}(?:,\d{3})+|\d{4,})/); return m ? Number(m[1].replace(/,/g, "")) : null; };
  if (/do not contact|unsubscribe/.test(t)) return { ...base, intent: "OPT_OUT" };
  if (/exclusiv|usage rights|paid ad/.test(t)) return { ...base, intent: "ADDITIONAL_TERMS", additional_terms: [/exclusiv/.test(t) ? "exclusivity" : "paid ad usage rights"] };
  if (/not interested|pass on this/.test(t)) return { ...base, intent: "DECLINE" };
  if (/^yes|i accept|i agree/.test(t)) return { ...base, intent: "ACCEPT", explicit_fee_acceptance: true, agreed_fee: num(t) ?? currentOffer };
  if (/could you do|my rate is|i need/.test(t)) return { ...base, intent: "COUNTEROFFER", requested_fee: num(t), firm_commitment: /i need/.test(t) };
  return base;
}
