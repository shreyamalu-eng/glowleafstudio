import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { validateWorkbook } from "@/lib/workbook/validate";
import { decideRsvp, type RsvpState } from "@/lib/negotiation/engine";
import type { Classification } from "@/lib/negotiation/types";
import { eventSubject, eventTemplate } from "@/lib/negotiation/compose";
import { makeWorkbook } from "../support/workbook";

const TODAY = { today: "2026-12-01" };
const GUESTS = ["guest_id", "name", "email", "vip"];
const EVENT = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];

describe("Guests + Event workbook (fixed format)", () => {
  it("accepts the BasilBrass template unchanged", () => {
    const v = validateWorkbook(fs.readFileSync(path.join(__dirname, "../fixtures/BasilBrass_Input_Template.xlsx")), TODAY);
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.kind).toBe("EVENT");
    expect(v.event).toMatchObject({ eventId: "EV-01", name: "Annual Client Dinner", capacity: 60, reminderGapMinutes: 15, rsvpWindowMinutes: 45 });
    expect(v.invitations.map((i) => [i.inviteCode, i.managerEmail])).toEqual([["G001", "malushreya27@gmail.com"], ["G002", "malushreya27@gmail.com"]]);
    expect(v.preview!.recipients.map((r) => r.email)).toEqual(["malushreya27@gmail.com", "shreya@inmykona.in"]);
  });

  it("puts VIP guests first and warns when guests exceed seats", () => {
    const v = validateWorkbook(makeWorkbook({
      Guests: [GUESTS, ["G1", "A", "a@x.co", "No"], ["G2", "B", "b@x.co", "Yes"], ["G3", "C", "c@x.co", ""]],
      Event: [EVENT, ["E1", "Dinner", 2, "host@x.co", 10, 30]] }), TODAY);
    expect(v.ok).toBe(true);
    expect(v.invitations.map((i) => i.inviteCode)).toEqual(["G2", "G1", "G3"]);
    expect(v.warnings[0].message).toMatch(/3 guests are invited for 2 seats/);
  });

  it("blocks bad event values with row-level errors (nothing sent)", () => {
    const v = validateWorkbook(makeWorkbook({
      Guests: [GUESTS, ["G1", "A", "", "Maybe"], ["G1", "B", "b@x.co", "No"]],
      Event: [EVENT, ["E1", "Dinner", 0, "not-an-email", 50, 30]] }), TODAY);
    expect(v.ok).toBe(false);
    const fields = v.errors.map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining(["venue_capacity", "host_email", "reminder_gap_minutes", "email", "vip", "guest_id"]));
  });

  it("requires exactly one event and both sheets", () => {
    expect(validateWorkbook(makeWorkbook({ Guests: [GUESTS, ["G1", "A", "a@x.co", "No"]], Event: [EVENT, ["E1", "D", 5, "h@x.co", 5, 30], ["E2", "D2", 5, "h@x.co", 5, 30]] }), TODAY).errors[0].message).toMatch(/one event per workbook/);
  });

  it("event emails start with the guest's invite id and ask for a clear yes/no", () => {
    expect(eventSubject("G001", "Annual Client Dinner")).toBe("[G001] Invitation: Annual Client Dinner");
    const b = eventTemplate("INVITE", { inviteCode: "G001", guestName: "Neha Joshi", eventName: "Annual Client Dinner", rsvpBy: new Date("2026-12-01T15:00:00Z"), senderName: "Shreya Malu" });
    expect(b).toMatch(/^Hi Neha,/);
    expect(b).toMatch(/"Yes, I'll attend" or "No, I can't make it"/);
    expect(b).toMatch(/8:30 pm IST/i);
  });
});

const S = (o: Partial<RsvpState> = {}): RsvpState => ({ status: "CONTACTED", vip: false, seatsLeft: 10, clarificationCount: 0, questionCount: 0, inboundCount: 1, maxQuestions: 2, maxInboundTurns: 8, ...o });
const C = (o: Partial<Classification>): Classification => ({ intent: "UNCLEAR", requested_fee: null, agreed_fee: null, explicit_fee_acceptance: false, firm_commitment: false,
  additional_terms: [], requires_escalation: false, escalation_reason: null, confidence: 0.9, reasoning_summary: "", creator_question: null, ...o });

describe("RSVP rules", () => {
  it("clear yes with seats → CONFIRMED; no seats → host decides", () => {
    expect(decideRsvp(S(), C({ intent: "ACCEPT", explicit_fee_acceptance: true }), "Yes, I'll attend").type).toBe("RSVP_YES");
    const full = decideRsvp(S({ seatsLeft: 0, vip: true }), C({ intent: "ACCEPT", explicit_fee_acceptance: true }), "Yes, I'll attend");
    expect(full).toMatchObject({ type: "ESCALATE", category: "AT_CAPACITY" });
  });
  it("no → DECLINED; vague → one clarification then DECLINED", () => {
    expect(decideRsvp(S(), C({ intent: "DECLINE" }), "Can't make it").type).toBe("RSVP_NO");
    expect(decideRsvp(S(), C({ intent: "ACCEPT", explicit_fee_acceptance: true }), "sounds good").type).toBe("ASK_CLARIFICATION");
    expect(decideRsvp(S({ status: "CLARIFICATION", clarificationCount: 1 }), C({ intent: "UNCLEAR" }), "maybe").type).toBe("DECLINE_UNCLEAR");
  });
  it("plus-one or special request → host; opt-out wins", () => {
    expect(decideRsvp(S(), C({ intent: "ADDITIONAL_TERMS", additional_terms: ["plus-one"] }), "Yes, can I bring my wife?")).toMatchObject({ type: "ESCALATE", category: "SPECIAL_REQUEST" });
    expect(decideRsvp(S(), C({ intent: "ACCEPT", explicit_fee_acceptance: true }), "Please don't email me again").type).toBe("OPT_OUT");
  });
});
