import { describe, expect, it } from "vitest";
import { creatorSubject, escalationSubject, SUMMARY_SUBJECT, templateBody, validateDraft } from "@/lib/negotiation/compose";
import { extractEmailAddress, htmlToText, isAutoReply, parseInviteCode, stripQuoted } from "@/lib/email/parse";
import { parseRawMail, replyAddressFor, replyTokenFromAddresses } from "@/lib/email/mailbox";
import { buildSummary } from "../support/summary";

const brief = { inviteCode: "INV-001", creatorName: "Riya Kapoor", campaign: "Glow Serum Launch", product: null, deliverables: "1 Reel and 2 Stories", postingDeadline: "2026-12-15", senderName: "Glowleaf Partnerships" };

describe("subjects and summary format", () => {
  it("creator subjects start with the invite id; escalation and summary use exact subjects", () => {
    expect(creatorSubject(brief)).toBe("[INV-001] Glow Serum Launch collab with Glowleaf");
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
    // reads like a personal note, not a brand mailer (helps Gmail file it in Primary)
    expect(b).not.toMatch(/Campaign:|Deliverables:|Fee:|!/);
    expect(b).toMatch(/Thanks,\nGlowleaf Partnerships$/);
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
    expect(replyTokenFromAddresses(["someone@else.com", "shreya+a1b2c3d4e5f60718@school.example"])).toBe("a1b2c3d4e5f60718");
    expect(replyTokenFromAddresses(["shreya@school.example"])).toBeNull();
  });
});

describe("mailbox parsing (real mailparser)", () => {
  it("parses a raw Gmail reply: sender, plus-address recipient, threading headers, body", async () => {
    const raw = [
      "Delivered-To: shreya+a1b2c3d4e5f60718@school.example",
      'From: "Riya K" <Riya.Kapoor@Example.com>',
      "To: Glowleaf Partnerships <shreya+a1b2c3d4e5f60718@school.example>",
      "Subject: Re: [INV-001] Glowleaf Creator Collaboration: Glow Serum Launch",
      "Message-ID: <reply-1@mail.example.com>",
      "In-Reply-To: <abc.glowleaf@school.example>",
      "References: <root.glowleaf@school.example> <abc.glowleaf@school.example>",
      "Date: Tue, 01 Dec 2026 10:00:00 +0530",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      "Yes, I agree to ₹12,000.",
      "",
      "On Mon, 30 Nov 2026 at 18:00, Glowleaf <shreya@school.example> wrote:",
      "> Hi Riya,",
    ].join("\r\n");
    const m = await parseRawMail(raw, "imap:1:42", 42);
    expect(m.from).toBe("riya.kapoor@example.com");
    expect(m.to).toContain("shreya+a1b2c3d4e5f60718@school.example");
    expect(replyTokenFromAddresses(m.to)).toBe("a1b2c3d4e5f60718");
    expect(m.inReplyTo).toBe("<abc.glowleaf@school.example>");
    expect(m.references).toContain("<root.glowleaf@school.example>");
    expect(m.messageId).toBe("<reply-1@mail.example.com>");
    expect(stripQuoted(m.text)).toBe("Yes, I agree to ₹12,000.");
    expect(m.key).toBe("imap:1:42");
  });

  it("builds per-invitation plus-addresses on the sender's own mailbox", () => {
    expect(replyAddressFor("shreya_malu@pg27.mesaschool.co", "a1b2c3d4e5f60718")).toBe("shreya_malu+a1b2c3d4e5f60718@pg27.mesaschool.co");
  });
});
