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
  // Kept identical for every message in the thread so mail clients thread it; always starts with [INV-xxx].
  return `[${b.inviteCode}] ${b.campaign} collab with Glowleaf`.replace(/[\r\n]+/g, " ");
}

export const escalationSubject = (inviteCode: string) => `ESCALATION [${inviteCode}]`;
export const SUMMARY_SUBJECT = "Creator outreach summary";

const firstName = (n: string) => n.trim().split(/\s+/)[0] || n;

/** "1 Reel and 2 Stories for Glow Serum Launch, posted by 15 December 2026" — one natural sentence, no labelled block. */
function briefLine(b: BriefContext) {
  return `${b.deliverables} for ${b.campaign}${b.product ? ` (${b.product})` : ""}, posted by ${formatDeadline(b.postingDeadline)}`;
}

/** Personal sign-off. Plain and short, like a person writing from their own inbox (keeps mail out of Promotions). */
function sign(b: BriefContext) {
  const name = b.senderName.trim();
  return `\n\nThanks,\n${name}${/glowleaf/i.test(name) ? "" : "\nGlowleaf"}`;
}

/**
 * Deterministic templates, written as short personal notes rather than brand mailers: no labelled field blocks,
 * no sales phrasing, no exclamation marks. Also the fallback whenever an AI draft fails validation.
 */
export function templateBody(kind: CreatorEmailKind, b: BriefContext, fee: number | null, extra?: { note?: string; answer?: string }): string {
  const hi = `Hi ${firstName(b.creatorName)},\n\n`;
  const f = fee ?? 0;
  const fee$ = formatINR(f);
  switch (kind) {
    case "INVITE":
      return hi +
        `I work with Glowleaf, the skincare brand, and I'd love to have you on our ${b.campaign}.\n\n` +
        `We're looking for ${briefLine(b)}. The fee would be ${fee$}.\n\n` +
        `If that works for you, just reply confirming that you agree to ${fee$} for these deliverables. If you had a different fee in mind, tell me and I'll see what I can do.` + sign(b);
    case "REMINDER":
      return hi +
        `Just checking you saw my note about ${b.campaign}: ${briefLine(b)}, for ${fee$}.\n\n` +
        `Could you let me know either way? A quick "yes, I agree to ${fee$}" is all I need.` + sign(b);
    case "CONFIRMATION":
      return hi +
        `Great, that's confirmed at ${fee$} for ${briefLine(b)}.\n\n` +
        `I'll be in touch shortly with the product and posting details.` + sign(b);
    case "PROPOSE_FEE":
      return hi +
        `Thanks for coming back to me. ${fee$} works for us for ${briefLine(b)}.\n\n` +
        `To lock it in, could you reply confirming that you agree to ${fee$} for these deliverables?` + sign(b);
    case "COUNTER_MAX":
      return hi +
        `Thanks for sharing your rate. The most I'm able to offer for this one is ${fee$}, for ${briefLine(b)}.\n\n` +
        `If that works, just reply confirming that you agree to ${fee$}.` + sign(b);
    case "DECLINE_OVER_MAX":
      return hi +
        `Thanks for considering it. Unfortunately I can't go beyond my offer for this campaign, so we'll have to leave it this time. ` +
        `I'd be glad to work together on a future one.` + sign(b);
    case "DECLINE_ACK":
      return hi + `Thanks for letting me know, completely understood. Hope we get to work together another time.` + sign(b);
    case "CLARIFICATION":
      return hi +
        `Thanks for your reply. Just so I understand you correctly: would you like to do ${briefLine(b)} for ${fee$}? ` +
        `Please reply "Yes, I agree to ${fee$}", tell me the fee you'd like instead, or let me know if you'd rather not take part.` + sign(b);
    case "CLOSE_UNCLEAR":
      return hi +
        `Thanks for getting back to me. As we couldn't confirm this one, I'll close it for now. Happy to reconnect on a future campaign.` + sign(b);
    case "ANSWER_QUESTION":
      return hi + `${extra?.answer ?? "Thanks for your question."}\n\n` +
        `To recap, it's ${briefLine(b)}, for ${fee$}. Could you reply confirming whether you agree to ${fee$} for these deliverables?` + sign(b);
    case "HOLDING":
      return hi +
        `Thanks for your reply. I've passed your request to our brand manager, who will get back to you directly.` + sign(b);
    case "MANAGER_UPDATE":
      return hi + `${extra?.note ?? ""}\n\n` +
        `So that's ${briefLine(b)}, for ${fee$}. Could you reply confirming that you agree to ${fee$} for these deliverables?` + sign(b);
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

/* ======================= Event RSVP emails (Guests + Event workbooks) ======================= */

export interface EventBrief {
  inviteCode: string;
  guestName: string;
  eventName: string;
  rsvpBy: Date | null; // when the RSVP window closes
  senderName: string;
}

export type EventEmailKind = "INVITE" | "REMINDER" | "RSVP_CONFIRMED" | "RSVP_DECLINED" | "CLARIFICATION" | "CLOSE_UNCLEAR" | "ANSWER_QUESTION" | "HOLDING" | "HOST_UPDATE";

export const eventSubject = (inviteCode: string, eventName: string) => `[${inviteCode}] Invitation: ${eventName}`.replace(/[\r\n]+/g, " ");

const rsvpTime = (d: Date | null) =>
  d ? d.toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) + " IST" : "soon";

export function eventTemplate(kind: EventEmailKind, b: EventBrief, extra?: { note?: string }): string {
  const hi = `Hi ${firstName(b.guestName)},\n\n`;
  const sign = `\n\nThanks,\n${b.senderName.trim()}`;
  switch (kind) {
    case "INVITE":
      return hi + `I'd love to have you at ${b.eventName}.\n\n` +
        `Could you let me know if you'll be joining? Just reply "Yes, I'll attend" or "No, I can't make it". ` +
        `Please reply by ${rsvpTime(b.rsvpBy)} so we can hold your seat.` + sign;
    case "REMINDER":
      return hi + `Just checking you saw my invitation to ${b.eventName}. ` +
        `Could you reply "Yes, I'll attend" or "No, I can't make it" by ${rsvpTime(b.rsvpBy)}?` + sign;
    case "RSVP_CONFIRMED":
      return hi + `Wonderful, you're confirmed for ${b.eventName}. Your seat is held, and we'll share the details closer to the date.` + sign;
    case "RSVP_DECLINED":
      return hi + `Thanks for letting me know, we'll miss you at ${b.eventName}. Hope to see you at the next one.` + sign;
    case "CLARIFICATION":
      return hi + `Thanks for your reply. Just so I get it right: will you be attending ${b.eventName}? ` +
        `Please reply "Yes, I'll attend" or "No, I can't make it".` + sign;
    case "CLOSE_UNCLEAR":
      return hi + `Thanks for getting back to me. As I couldn't confirm your RSVP for ${b.eventName}, I've marked you as not attending for now.` + sign;
    case "ANSWER_QUESTION":
      return hi + `Good question. I've passed it to our host, who'll get back to you. ` +
        `In the meantime, could you let me know if you'll be attending ${b.eventName}? A quick "Yes, I'll attend" or "No, I can't make it" is perfect.` + sign;
    case "HOLDING":
      return hi + `Thanks for your reply. I've passed it to our host, who will get back to you directly.` + sign;
    case "HOST_UPDATE":
      return hi + `${extra?.note ?? ""}\n\nCould you confirm whether you'll be attending ${b.eventName}? Just reply "Yes, I'll attend" or "No, I can't make it".` + sign;
  }
}
