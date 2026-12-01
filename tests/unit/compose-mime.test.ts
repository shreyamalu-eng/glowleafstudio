import { describe, expect, it } from "vitest";
import { creatorSubject, escalationSubject, SUMMARY_SUBJECT, templateBody, validateDraft } from "@/lib/negotiation/compose";
import { buildRawMessage, extractBody, extractEmailAddress, isAutoReply, parseInviteCode, replyAddressFor, replyTokenFromAddresses, stripQuoted } from "@/lib/gmail/mime";
import { buildSummary } from "../support/summary";

const brief = { inviteCode: "INV-001", creatorName: "Riya Kapoor", campaign: "Glow Serum Launch", product: null, deliverables: "1 Reel and 2 Stories", postingDeadline: "2026-12-15", senderName: "Glowleaf Partnerships" };

describe("subjects and summary format", () => {
  it("creator subjects start with the invite id; escalation and summary use exact subjects", () => {
    expect(creatorSubject(brief)).toBe("[INV-001] Glowleaf Creator Collaboration: Glow Serum Launch");
    expect(escalationSubject("INV-004")).toBe("ESCALATION [INV-004]");
    expect(SUMMARY_SUBJECT).toBe("Creator outreach summary");
  });

  it("24/25. summary has exactly one line per invitation in the required format", () => {
    const body = buildSummary([
      { invite_code: "INV-001", status: "CONFIRMED", agreed_fee: 12000 },
      { invite_code: "INV-002", status: "DECLINED", agreed_fee: null },
      { invite_code: "INV-003", status: "NO_RESPONSE", agreed_fee: null },
      { invite_code: "INV-004", status: "ESCALATED", agreed_fee: null },
    ]);
    expect(body).toBe("INV-001 | CONFIRMED | 12000\nINV-002 | DECLINED | -\nINV-003 | NO_RESPONSE | -\nINV-004 | ESCALATED | -");
  });

  it("invitation email contains the brief, fee and an explicit-confirmation request", () => {
    const b = templateBody("INVITE", brief, 10000);
    expect(b).toContain("Hi Riya");
    expect(b).toContain("1 Reel and 2 Stories");
    expect(b).toContain("15 December 2026");
    expect(b).toContain("₹10,000");
    expect(b).toMatch(/reply confirming that you agree to ₹10,000/);
  });
});

describe("AI draft guardrails", () => {
  it("rejects drafts with other amounts, rights language or leaked limits", () => {
    expect(validateDraft("COUNTER_MAX", "Hi Riya, we can offer ₹15,000 for the reel. Please confirm. Warm regards", 15000)).toBeNull();
    expect(validateDraft("COUNTER_MAX", "Hi Riya, we can offer ₹16,000 for the reel. Please confirm.", 15000)).toMatch(/not the permitted fee/);
    expect(validateDraft("PROPOSE_FEE", "Hi Riya, ₹12,000 works and exclusivity is fine. Please confirm.", 12000)).toMatch(/rights/);
    expect(validateDraft("COUNTER_MAX", "Hi Riya, ₹15,000 is our maximum approved budget. Please confirm.", 15000)).toMatch(/internal limits/);
    expect(validateDraft("DECLINE_ACK", "Hi Riya, thanks for letting us know — hope to work together soon.", null)).toBeNull();
  });
});

describe("MIME", () => {
  it("builds a threaded, UTF-8 safe message and strips header injection", () => {
    const raw = buildRawMessage({ from: '"Glowleaf" <me@gmail.com>', to: ["riya@example.com"], subject: "[INV-001] Hi\r\nBcc: evil@x.com", body: "Fee ₹10,000",
      messageId: "<a@b>", inReplyTo: "<x@y>", references: "<r@s> <x@y>" });
    const text = Buffer.from(raw, "base64url").toString("utf8");
    expect(text).toContain("To: riya@example.com");
    expect(text).toContain("In-Reply-To: <x@y>");
    expect(text).not.toMatch(/\r\nBcc:/);
    const body = text.split("\r\n\r\n")[1].replace(/\r\n/g, "");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("Fee ₹10,000");
  });

  it("parses replies: sender, body, quoted text removal, invite code", () => {
    expect(extractEmailAddress('"Riya K" <Riya.Kapoor@Example.com>')).toBe("riya.kapoor@example.com");
    const reply = "Yes, I agree to 12,000.\n\nOn Mon, 1 Dec 2026 at 10:00, Glowleaf Partnerships <me@gmail.com>\nwrote:\n> Hi Riya,\n> Fee: ₹10,000";
    expect(stripQuoted(reply)).toBe("Yes, I agree to 12,000.");
    expect(stripQuoted("Sounds good\n> quoted")).toBe("Sounds good");
    expect(parseInviteCode("Re: [INV-007] Glowleaf Creator Collaboration")).toBe("INV-007");
    const payload = { mimeType: "multipart/alternative", parts: [
      { mimeType: "text/plain", body: { data: Buffer.from("plain body").toString("base64url") } },
      { mimeType: "text/html", body: { data: Buffer.from("<p>html</p>").toString("base64url") } }] };
    expect(extractBody(payload)).toBe("plain body");
    expect(extractBody({ mimeType: "text/html", body: { data: Buffer.from("<div>Hi<br>there</div>").toString("base64url") } })).toBe("Hi\nthere");
    expect(isAutoReply({ "auto-submitted": "auto-replied" }, "Re: x")).toBe(true);
    expect(isAutoReply({}, "Out of office: back Monday")).toBe(true);
  });

  it("builds and reads per-invitation plus-addresses", () => {
    expect(replyAddressFor("shreya@school.example", "a1b2c3d4e5f60718")).toBe("shreya+a1b2c3d4e5f60718@school.example");
    expect(replyTokenFromAddresses(["x@y.com", "shreya+a1b2c3d4e5f60718@school.example"])).toBe("a1b2c3d4e5f60718");
    expect(replyTokenFromAddresses(["shreya@school.example", "a+notatoken@b.com"])).toBeNull();
  });
});
