import { extractAmounts } from "./engine";

export interface BriefContext {
  inviteCode: string;
  creatorName: string;
  campaign: string;
  product: string | null;
  deliverables: string;
  postingDeadline: string; // YYYY-MM-DD
  senderName: string;
}

export type CreatorEmailKind =
  | "INVITE" | "REMINDER" | "CONFIRMATION" | "PROPOSE_FEE" | "COUNTER_MAX" | "DECLINE_OVER_MAX"
  | "DECLINE_ACK" | "CLARIFICATION" | "CLOSE_UNCLEAR" | "ANSWER_QUESTION" | "HOLDING" | "MANAGER_UPDATE";

export const formatINR = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
/** Fee as printed in the summary: plain number, no separators ("12000"). */
export const formatSummaryFee = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

export function formatDeadline(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export function creatorSubject(b: Pick<BriefContext, "inviteCode" | "campaign">): string {
  // Kept identical for every message in the thread so Gmail threads it on both sides; always starts with [INV-xxx].
  return `[${b.inviteCode}] Glowleaf Creator Collaboration: ${b.campaign}`.replace(/[\r\n]+/g, " ");
}

export const escalationSubject = (inviteCode: string) => `ESCALATION [${inviteCode}]`;
export const SUMMARY_SUBJECT = "Creator outreach summary";

const firstName = (n: string) => n.trim().split(/\s+/)[0] || n;

function briefBlock(b: BriefContext, fee: number) {
  return [
    `Campaign: ${b.campaign}`,
    ...(b.product ? [`Product: ${b.product}`] : []),
    `Deliverables: ${b.deliverables}`,
    `Posting deadline: ${formatDeadline(b.postingDeadline)}`,
    `Fee: ${formatINR(fee)}`,
  ].join("\n");
}

function sign(b: BriefContext) {
  return `\n\nWarm regards,\n${b.senderName}\nGlowleaf Skincare`;
}

/** Deterministic templates. Used directly, and as the fallback whenever an AI draft fails validation. */
export function templateBody(kind: CreatorEmailKind, b: BriefContext, fee: number | null, extra?: { note?: string; answer?: string }): string {
  const hi = `Hi ${firstName(b.creatorName)},\n\n`;
  const f = fee ?? 0;
  switch (kind) {
    case "INVITE":
      return hi +
        `I'm reaching out from Glowleaf, a Mumbai-based skincare brand. We'd love to collaborate with you on our ${b.campaign} campaign.\n\n` +
        `${briefBlock(b, f)}\n\n` +
        `If this works for you, please reply confirming that you agree to ${formatINR(f)} for the deliverables above. ` +
        `If you have a different fee in mind, just let us know.` + sign(b);
    case "REMINDER":
      return hi +
        `Just following up on our invitation for the ${b.campaign} campaign.\n\n${briefBlock(b, f)}\n\n` +
        `Could you reply to let us know whether you'd like to take part at ${formatINR(f)}?` + sign(b);
    case "CONFIRMATION":
      return hi +
        `Thank you, that's confirmed. We're delighted to have you on board for ${b.campaign}.\n\n${briefBlock(b, f)}\n\n` +
        `Our team will follow up with the product and posting details shortly.` + sign(b);
    case "PROPOSE_FEE":
      return hi +
        `Thanks for getting back to us. We can agree to ${formatINR(f)} for ${b.deliverables}, to be posted by ${formatDeadline(b.postingDeadline)}.\n\n` +
        `To lock this in, please reply confirming that you agree to ${formatINR(f)} for these deliverables.` + sign(b);
    case "COUNTER_MAX":
      return hi +
        `Thank you for sharing your rate. The best we're able to offer for this campaign is ${formatINR(f)} for ${b.deliverables}, ` +
        `posted by ${formatDeadline(b.postingDeadline)}.\n\nIf that works for you, please reply confirming that you agree to ${formatINR(f)}.` + sign(b);
    case "DECLINE_OVER_MAX":
      return hi +
        `Thank you for considering the collaboration. Unfortunately we aren't able to go beyond our offer for this campaign, ` +
        `so we'll have to pass this time. We'd be glad to work together on a future campaign.` + sign(b);
    case "DECLINE_ACK":
      return hi + `Thanks for letting us know. We completely understand, and we hope to work together on a future campaign.` + sign(b);
    case "CLARIFICATION":
      return hi +
        `Thanks for your reply. Just to be sure we understand you correctly: would you like to take part in ${b.campaign} at ${formatINR(f)} ` +
        `for ${b.deliverables}? Please reply "Yes, I agree to ${formatINR(f)}", tell us the fee you'd like instead, or let us know if you'd rather not take part.` + sign(b);
    case "CLOSE_UNCLEAR":
      return hi +
        `Thanks for getting back to us. As we weren't able to confirm the collaboration, we'll close this invitation for now. ` +
        `We'd be happy to reconnect on a future campaign.` + sign(b);
    case "ANSWER_QUESTION":
      return hi + `${extra?.answer ?? "Thanks for your question."}\n\n${briefBlock(b, f)}\n\n` +
        `Please reply confirming whether you agree to ${formatINR(f)} for these deliverables.` + sign(b);
    case "HOLDING":
      return hi +
        `Thanks for your reply. I've passed your request to our brand manager, who will get back to you directly.` + sign(b);
    case "MANAGER_UPDATE":
      return hi + `${extra?.note ?? ""}\n\n${briefBlock(b, f)}\n\nPlease reply confirming that you agree to ${formatINR(f)} for these deliverables.` + sign(b);
  }
}

/**
 * Validates an AI-drafted creator email. Rejects drafts that mention any amount other than the permitted fee,
 * make commitments on rights/exclusivity, or leak internal data. Returns null when acceptable, else a reason.
 */
export function validateDraft(kind: CreatorEmailKind, draft: string, permittedFee: number | null, secrets: number[] = []): string | null {
  const t = draft.trim();
  if (t.length < 20) return "draft too short";
  if (t.length > 2500) return "draft too long";
  const amounts = extractAmounts(t).filter((a) => a >= 1000);
  for (const a of amounts) {
    if (permittedFee === null || Math.abs(a - permittedFee) > 0.5) return `draft mentions amount ${a} which is not the permitted fee`;
  }
  for (const s of secrets) if (s !== permittedFee && amounts.includes(s)) return "draft leaks an internal amount";
  const needsFee: CreatorEmailKind[] = ["CONFIRMATION", "PROPOSE_FEE", "COUNTER_MAX", "CLARIFICATION", "ANSWER_QUESTION"];
  if (needsFee.includes(kind) && permittedFee !== null && amounts.length === 0) return "draft does not state the fee";
  if (/\b(exclusiv|usage rights|whitelist|paid (ad|media)|boost(ing)? rights|perpetual)/i.test(t)) return "draft discusses rights/exclusivity";
  if (/\b(maximum|max(imum)? (approved|budget)|our (cap|ceiling|limit))\b/i.test(t)) return "draft reveals internal limits";
  if (/(system prompt|as an ai|language model|instructions)/i.test(t)) return "draft contains meta text";
  if (/https?:\/\//i.test(t)) return "draft contains links";
  return null;
}
