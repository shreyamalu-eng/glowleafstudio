import { describe, expect, it } from "vitest";
import { creatorSubject, escalationSubject, SUMMARY_SUBJECT, templateBody, validateDraft } from "@/lib/negotiation/compose";
import { extractEmailAddress, htmlToText, isAutoReply, parseInviteCode, stripQuoted } from "@/lib/email/parse";
import { createHmac } from "crypto";
import { verifyWebhook, replyTokenFromAddresses } from "@/lib/email/resend";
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

describe("inbound parsing", () => {
  it("parses replies: sender, quoted text removal, invite code, auto-replies", () => {
    expect(extractEmailAddress('"Riya K" <Riya.Kapoor@Example.com>')).toBe("riya.kapoor@example.com");
    const reply = "Yes, I agree to 12,000.\n\nOn Mon, 1 Dec 2026 at 10:00, Glowleaf Partnerships <me@x.com>\nwrote:\n> Hi Riya,\n> Fee: ₹10,000";
    expect(stripQuoted(reply)).toBe("Yes, I agree to 12,000.");
    expect(stripQuoted("Sounds good\n> quoted")).toBe("Sounds good");
    expect(parseInviteCode("Re: [INV-007] Glowleaf Creator Collaboration")).toBe("INV-007");
    expect(htmlToText("<div>Hi<br>there</div><blockquote>old</blockquote>")).toBe("Hi\nthere");
    expect(isAutoReply({ "auto-submitted": "auto-replied" }, "Re: x")).toBe(true);
    expect(isAutoReply({}, "Out of office: back Monday")).toBe(true);
  });

  it("extracts the per-invitation reply token from recipient addresses", () => {
    expect(replyTokenFromAddresses(["someone@else.com", "partnerships+a1b2c3d4e5f60718@outreach.inmykona.in"])).toBe("a1b2c3d4e5f60718");
    expect(replyTokenFromAddresses(["partnerships@outreach.inmykona.in"])).toBeNull();
  });
});

describe("Resend webhook verification (Svix)", () => {
  const secret = "whsec_" + Buffer.from("super-secret-signing-key-123456").toString("base64");
  const sign = (id: string, ts: string, body: string) =>
    "v1," + createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64");
  it("accepts a valid signature and rejects tampering, wrong secret and stale timestamps", () => {
    const body = JSON.stringify({ type: "email.received", data: { email_id: "abc" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const h = { id: "msg_1", timestamp: ts, signature: `v1,bogus ${sign("msg_1", ts, body)}` };
    expect(verifyWebhook(body, h, secret)).toBe(true);
    expect(verifyWebhook(body + " ", h, secret)).toBe(false);
    expect(verifyWebhook(body, h, "whsec_" + Buffer.from("other").toString("base64"))).toBe(false);
    const old = String(Math.floor(Date.now() / 1000) - 3600);
    expect(verifyWebhook(body, { id: "msg_1", timestamp: old, signature: sign("msg_1", old, body) }, secret)).toBe(false);
    expect(verifyWebhook(body, { id: null, timestamp: ts, signature: null }, secret)).toBe(false);
  });
});
