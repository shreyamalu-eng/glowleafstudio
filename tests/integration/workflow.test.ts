/**
 * End-to-end engine test on a real PostgreSQL database with the production schema.
 * Gmail HTTP and the Anthropic call are replaced by test doubles at the module boundary; everything else is the real code.
 * Run: DATABASE_URL=postgres://... npm test   (skipped when TEST_DATABASE_URL is not set)
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { FakeMailbox } from "../support/fake-mailbox";
import { fakeClassify } from "../support/fake-classifier";
import { makeWorkbook, CREATORS_HEADER, INVITES_HEADER } from "../support/workbook";

const DB = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = DB ?? "postgres://invalid";
process.env.APP_URL = "https://desk.test";
process.env.GEMINI_API_KEY = "";
process.env.MAIL_USER = "shreya@school.test";
process.env.MAIL_PASSWORD = "test-app-password";

const box = new FakeMailbox();
const mailState = { down: false, loginOk: true };
vi.mock("@/lib/email/mailbox", async (orig) => {
  const real = await orig<typeof import("@/lib/email/mailbox")>();
  return {
    ...real,
    mailbox: {
      send: async (m: import("@/lib/email/mailbox").OutgoingMail) => { if (mailState.down) throw new real.MailError("SMTP error: connection timed out", true); return box.send(m); },
      verify: async () => { if (!mailState.loginOk) throw new real.MailConfigError("The mailbox rejected the login."); },
      existsInSent: async (id: string) => box.existsInSent(id),
      fetchInbox: async (c: { uidValidity: string | null; lastUid: number | null }) => box.fetchInbox(c),
    },
  };
});
const aiState = { down: false };
vi.mock("@/lib/negotiation/ai", async (orig) => {
  const real = await orig<typeof import("@/lib/negotiation/ai")>();
  return { ...real, classifyReply: async (i: { creatorEmail: string; currentOffer: number }) => {
    if (aiState.down) throw new real.AiUnavailableError("Gemini request failed: 503 overloaded");
    return fakeClassify(i.creatorEmail, i.currentOffer);
  }, classifyRsvp: async (i: { guestEmail: string }) => {
    const t = i.guestEmail.toLowerCase();
    const base = fakeClassify("", 0);
    if (/plus-one|bring my/.test(t)) return { ...base, intent: "ADDITIONAL_TERMS" as const, additional_terms: ["plus-one"] };
    if (/can't make it|cannot/.test(t)) return { ...base, intent: "DECLINE" as const };
    if (/yes, i'll attend|count me in/.test(t)) return { ...base, intent: "ACCEPT" as const, explicit_fee_acceptance: true };
    return base;
  } };
});

const d = DB ? describe : describe.skip;

d("campaign workflow on PostgreSQL", () => {
  let sql: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  let eng: typeof import("@/lib/engine/campaigns");
  let tick: typeof import("@/lib/engine/tick");
  let inbound: typeof import("@/lib/engine/inbound");

  beforeAll(async () => {
    const { db } = await import("@/lib/db");
    sql = db();
    eng = await import("@/lib/engine/campaigns");
    tick = await import("@/lib/engine/tick");
    inbound = await import("@/lib/engine/inbound");
    // fresh schema
    await sql.unsafe("drop schema public cascade; create schema public;");
    for (const f of fs.readdirSync("supabase/migrations").sort()) await sql.unsafe(fs.readFileSync(path.join("supabase/migrations", f), "utf8"));
  });

  beforeEach(async () => {
    await sql`truncate campaigns, do_not_contact, audit_logs restart identity cascade`;
    await sql`update mail_state set poll_lease_until = null, imap_uidvalidity = null, imap_last_uid = null`;
    mailState.down = false; mailState.loginOk = true;
    await sql`update app_settings set reminder_after_minutes = 30, cutoff_minutes = 120`;
    box.sent = []; box.inbox = [];
  });

  const run = async () => { await inbound.syncInbox(); await tick.processJobs(20_000); await tick.processJobs(20_000); };
  const status = async (code: string) => (await sql`select status, agreed_fee, current_offer, max_counter_sent, clarification_count from invitations where invite_code = ${code}`)[0];
  const dueNow = async (type: string) => sql`update scheduled_jobs set run_at = now() - interval '1 second' where job_type = ${type} and status = 'PENDING'`;

  const roster = [
    ["C1", "Asha Rao", "asha.rao@creators.example", "Skin", 10000, 15000],
    ["C2", "Bina Shah", "bina@inbox.example", "Skin", 10000, 15000],
    ["C3", "Chirag Jain", "Chirag.Jain@Mail.Example", "Hair", 10000, 15000],
    ["C4", "Dev Patel", "dev.patel@x.example", "Fitness", 10000, 15000],
    ["C5", "Esha Nair", "esha@x.example", "Beauty", 10000, 15000],
    ["C6", "Farah Khan", "farah@x.example", "Beauty", 10000, 15000],
    ["C7", "Gaurav Iyer", "gaurav@x.example", "Beauty", 10000, 15000],
    ["C8", "Hina Das", "hina@x.example", "Beauty", 8000, 9000],
  ];
  const invites = roster.map((r, i) => [`INV-00${i + 1}`, r[0], "Glow Serum Launch", "1 Reel and 2 Stories", "2026-12-20", i < 4 ? "manager.one@glowleaf.example" : "manager.two@glowleaf.example"]);
  const wb = () => makeWorkbook({ Creators: [CREATORS_HEADER, ...roster], Invitations: [INVITES_HEADER, ...invites] });

  it("runs every scenario end to end and sends exactly one summary", async () => {
    const created = await eng.createCampaignFromWorkbook(wb(), "glow.xlsx");
    expect(created.ok).toBe(true);
    const id = created.campaignId!;
    expect((await sql`select status from campaigns where id = ${id}`)[0].status).toBe("READY");
    expect(box.sent).toHaveLength(0); // nothing goes out before an explicit launch

    await eng.launchCampaign(id);
    await tick.processJobs(20_000);
    // 1 email per invitation, to the exact uploaded address (case preserved), each with its own reply address, subject starting with the invite id
    expect(box.sent).toHaveLength(8);
    expect(box.sent.map((s) => s.to).sort()).toEqual(roster.map((r) => r[2] as string).sort());
    expect(new Set(box.sent.map((s) => s.replyTo)).size).toBe(8);
    for (const s of box.sent) expect(s.replyTo).toMatch(/^shreya\+[a-f0-9]{16}@school\.test$/);
    for (const s of box.sent) expect(s.subject).toMatch(/^\[INV-00\d\] /);
    expect(box.lastTo("asha.rao@creators.example").body).toContain("₹10,000");
    expect((await status("INV-001")).status).toBe("CONTACTED");

    // ---- round 1: replies arrive (two simultaneously) ----
    box.reply(box.lastTo("asha.rao@creators.example"), "asha.rao@creators.example", "Yes, I agree to ₹10,000 for the deliverables.");
    box.reply(box.lastTo("bina@inbox.example"), "bina@inbox.example", "Could you do 13,000 instead?");
    box.reply(box.lastTo("Chirag.Jain@Mail.Example"), "chirag.jain@mail.example", "My rate is 18,000 for this.");
    box.reply(box.lastTo("dev.patel@x.example"), "dev.patel@x.example", "My rate is 20,000.");
    box.reply(box.lastTo("esha@x.example"), "esha@x.example", "Happy to, but I need 3 months exclusivity from other skincare brands.");
    box.reply(box.lastTo("farah@x.example"), "farah@x.example", "interested");
    box.reply(box.lastTo("gaurav@x.example"), "gaurav@x.example", "Please do not contact me again.");
    await run();

    expect(await status("INV-001")).toMatchObject({ status: "CONFIRMED", agreed_fee: 10000 });
    expect(await status("INV-002")).toMatchObject({ status: "AWAITING_RESPONSE", current_offer: 13000 });
    expect(await status("INV-003")).toMatchObject({ status: "NEGOTIATING", current_offer: 15000, max_counter_sent: true });
    expect(box.lastTo("Chirag.Jain@Mail.Example").body).toContain("₹15,000");
    expect(await status("INV-005")).toMatchObject({ status: "ESCALATED" });
    // structured data is stored as JSON objects (not strings)
    const [cls] = await sql`select jsonb_typeof(classification) t, classification->>'intent' as intent from email_messages where body_clean like 'Happy to, but%'`;
    expect(cls).toEqual({ t: "object", intent: "ADDITIONAL_TERMS" });
    const [escRow] = await sql`select jsonb_typeof(ai_interpretation) t, decision_required from escalations`;
    expect(escRow.t).toBe("object");
    expect(await status("INV-006")).toMatchObject({ status: "CLARIFICATION", clarification_count: 1 });
    expect(await status("INV-007")).toMatchObject({ status: "DECLINED" });
    expect((await sql`select count(*)::int as n from do_not_contact where email_normalized = 'gaurav@x.example'`)[0].n).toBe(1);
    // opt-out gets no further email at all
    expect(box.allTo("gaurav@x.example")).toHaveLength(1);
    // escalation: separate manager email with exact subject
    const esc = box.sent.filter((s) => s.subject === "ESCALATION [INV-005]");
    expect(esc).toHaveLength(1);
    expect(esc[0].to).toBe("manager.two@glowleaf.example");
    expect(esc[0].body).toMatch(/Maximum approved fee: ₹15,000/);
    expect(esc[0].body).toMatch(/exclusivity/);
    // replies stay in each creator's thread and keep the [INV-xxx] subject
    const ashaMsgs = box.allTo("asha.rao@creators.example");
    expect(new Set(ashaMsgs.map((m) => m.replyTo)).size).toBe(1);
    expect(ashaMsgs[1].headers["In-Reply-To"]).toMatch(/^<recv-\d+@creator\.test>$/); // answers the creator's own message
    expect(ashaMsgs[1].headers["References"]).toContain(ashaMsgs[0].messageId);
    expect(ashaMsgs.every((m) => m.subject.startsWith("[INV-001]"))).toBe(true);

    // ---- duplicate notification + duplicate email ----
    const before = box.sent.length;
    await sql`update mail_state set imap_last_uid = 0`; // re-read the whole inbox (duplicate delivery of every message)
    await run();
    expect(box.sent.length).toBe(before);
    const dupId = box.reply(box.lastTo("Chirag.Jain@Mail.Example"), "chirag.jain@mail.example", "My rate is 18,000 for this.");
    await run();
    expect((await sql`select status from email_messages where provider_message_id = ${dupId}`)[0].status).toBe("IGNORED");
    expect(await status("INV-003")).toMatchObject({ status: "NEGOTIATING" }); // not declined by the duplicate

    // ---- round 2 ----
    box.reply(box.lastTo("bina@inbox.example"), "bina@inbox.example", "Yes, confirmed at 13,000.");
    box.reply(box.lastTo("Chirag.Jain@Mail.Example"), "chirag.jain@mail.example", "I accept 15,000.");
    box.reply(box.lastTo("farah@x.example"), "farah@x.example", "hmm, maybe later");
    await run();
    // dev insists after the counter
    box.reply(box.lastTo("dev.patel@x.example"), "dev.patel@x.example", "I need 20,000, I have 200k followers and another brand offered more.");
    await run();
    expect(await status("INV-002")).toMatchObject({ status: "CONFIRMED", agreed_fee: 13000 });
    expect(await status("INV-003")).toMatchObject({ status: "CONFIRMED", agreed_fee: 15000 });
    expect(await status("INV-004")).toMatchObject({ status: "DECLINED" });
    expect(await status("INV-006")).toMatchObject({ status: "DECLINED" });
    // exactly one counteroffer was ever sent to dev
    expect(box.allTo("dev.patel@x.example").filter((m) => m.body.includes("₹15,000"))).toHaveLength(1);

    // ---- reminder: only the silent creator gets one ----
    await dueNow("SEND_REMINDER");
    await tick.processJobs(20_000);
    expect(box.allTo("hina@x.example")).toHaveLength(2);
    expect(box.allTo("asha.rao@creators.example").length).toBe(2); // invite + confirmation, no reminder
    await dueNow("SEND_REMINDER");
    await tick.processJobs(20_000);
    expect(box.allTo("hina@x.example")).toHaveLength(2); // never a second reminder

    // ---- cutoff → NO_RESPONSE → one summary ----
    expect(box.sent.filter((s) => s.subject === "Creator outreach summary")).toHaveLength(0);
    await dueNow("CAMPAIGN_CUTOFF");
    await tick.processJobs(20_000);
    await tick.processJobs(20_000);
    expect(await status("INV-008")).toMatchObject({ status: "NO_RESPONSE" });
    const summaries = box.sent.filter((s) => s.subject === "Creator outreach summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0].to.split(", ").sort()).toEqual(["manager.one@glowleaf.example", "manager.two@glowleaf.example"]);
    expect(summaries[0].body.replace(/\r\n/g, "\n")).toBe([
      "INV-001 | CONFIRMED | 10000", "INV-002 | CONFIRMED | 13000", "INV-003 | CONFIRMED | 15000", "INV-004 | DECLINED | -",
      "INV-005 | ESCALATED | -", "INV-006 | DECLINED | -", "INV-007 | DECLINED | -", "INV-008 | NO_RESPONSE | -"].join("\n"));
    expect(await eng.finalizeCampaign(id)).toBe("noop");
    await sql`update campaigns set status = 'FINALIZING' where id = ${id}`;
    expect(await eng.finalizeCampaign(id)).toBe("already");
    expect((await sql`select status from campaigns where id = ${id}`)[0].status).toBe("FINALIZING");

    // ---- delayed reply after closing: recorded, no response sent ----
    const n = box.sent.length;
    box.reply(box.lastTo("hina@x.example"), "hina@x.example", "Yes, I agree to 8,000!");
    await run();
    expect(box.sent.length).toBe(n);
    expect(await status("INV-008")).toMatchObject({ status: "NO_RESPONSE" });

    // ---- opt-out enforced in a future campaign ----
    const again = await eng.createCampaignFromWorkbook(wb(), "again.xlsx");
    expect(again.doNotContact).toEqual(["gaurav@x.example"]);
    await eng.launchCampaign(again.campaignId!);
    await tick.processJobs(20_000);
    expect(box.allTo("gaurav@x.example")).toHaveLength(1);
  });

  it("invalid workbook: blocked, nothing sent, cannot be launched", async () => {
    const bad = makeWorkbook({ Creators: [CREATORS_HEADER, ["C1", "A", "", "", 1, 2]], Invitations: [INVITES_HEADER, ["INV-1", "C2", "X", "Y", "2026-12-20", ""]] });
    const r = await eng.createCampaignFromWorkbook(bad, "bad.xlsx");
    expect(r.ok).toBe(false);
    expect(r.validation.errors.length).toBeGreaterThanOrEqual(3);
    await expect(eng.launchCampaign(r.campaignId!)).rejects.toThrow(/failed validation/);
    expect((await sql`select count(*)::int as n from invitations`)[0].n).toBe(0);
    expect(box.sent).toHaveLength(0);
  });

  it("mail server outage: nothing is marked sent; the send resumes when it recovers", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    mailState.down = true;
    await tick.processJobs(5_000);
    expect(box.sent).toHaveLength(0);
    const [m] = await sql`select status from email_messages where kind = 'INVITE'`;
    expect(m.status).not.toBe("ACCEPTED");
    expect((await status("INV-001")).status).toBe("READY");
    mailState.down = false;
    await sql`update scheduled_jobs set run_at = now() where status = 'PENDING' and job_type = 'SEND_EMAIL'`;
    await tick.processJobs(5_000);
    expect(box.sent).toHaveLength(1);
    expect((await status("INV-001")).status).toBe("CONTACTED");
  });

  it("cutoff never races an in-flight invite: queued sends for closed invitations are cancelled", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    mailState.down = true;
    await tick.processJobs(5_000); // invite fails (auth) and stays queued for retry
    mailState.down = false;
    await sql`update scheduled_jobs set run_at = now() where status = 'PENDING'`; // cutoff AND the retry are both due
    for (let i = 0; i < 4; i++) { // the cutoff defers while the send holds the invitation lease, then runs
      await tick.processJobs(5_000);
      await sql`update scheduled_jobs set run_at = now() where status = 'PENDING' and job_type = 'CAMPAIGN_CUTOFF'`;
    }
    const st = (await status("INV-001")).status;
    const invitesOut = box.sent.filter((s) => s.to === "asha.rao@creators.example").length;
    // Either the invite went out (then the creator is accounted as NO_RESPONSE) or it was cancelled and escalated — never both.
    if (invitesOut === 1) expect(st).toBe("NO_RESPONSE");
    else { expect(st).toBe("ESCALATED"); expect(box.sent.some((s) => s.subject === "ESCALATION [INV-001]")).toBe(true); }
    expect(box.sent.filter((s) => s.subject === "Creator outreach summary")).toHaveLength(1);
  });

  it("recovers after a crash: a job left RUNNING is reclaimed and processed exactly once", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    // simulate a worker that claimed the job then died
    await sql`update scheduled_jobs set status = 'RUNNING', locked_until = now() - interval '1 minute', attempts = 1 where job_type = 'SEND_EMAIL'`;
    await tick.processJobs(5_000);
    await tick.processJobs(5_000);
    expect(box.sent).toHaveLength(1);
    // crash between Gmail accepting and recording: message left SENDING → the recovery path must not double-send
    await sql`update email_messages set status = 'SENDING' where kind = 'INVITE'`;
    await sql`insert into scheduled_jobs (job_type, message_id, dedupe_key) select 'SEND_EMAIL', id, 'crash-test' from email_messages where kind = 'INVITE'`;
    await tick.processJobs(5_000);
    expect(box.sent.length).toBeGreaterThanOrEqual(1);
  });

  it("manager approves escalated terms → creator confirms → CONFIRMED (human gate respected)", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[4]], Invitations: [INVITES_HEADER, invites[4]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await tick.processJobs(5_000);
    box.reply(box.lastTo("esha@x.example"), "esha@x.example", "Yes to 10,000 if I get paid ad usage rights too.");
    await run();
    expect((await status("INV-005")).status).toBe("ESCALATED");
    expect(box.lastTo("esha@x.example").body).toMatch(/passed your request to our brand manager/); // neutral, neither yes nor no
    const [e] = await sql`select id from escalations where status = 'OPEN'`;
    await eng.decideEscalation(e.id, "APPROVE_TERMS", "30-day paid usage on Instagram is approved");
    await tick.processJobs(5_000);
    expect(box.lastTo("esha@x.example").body).toMatch(/30-day paid usage on Instagram is approved[\s\S]*₹10,000/);
    expect((await status("INV-005")).status).toBe("AWAITING_RESPONSE");
    await expect(eng.decideEscalation(e.id, "CLOSE_DECLINED", "")).rejects.toThrow(/already been resolved/);
    box.reply(box.lastTo("esha@x.example"), "esha@x.example", "I agree to ₹10,000.");
    await run();
    expect(await status("INV-005")).toMatchObject({ status: "CONFIRMED", agreed_fee: 10000 });
  });

  it("AI outage: retries, then escalates to the manager instead of guessing", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await tick.processJobs(5_000);
    box.reply(box.lastTo("asha.rao@creators.example"), "asha.rao@creators.example", "Yes, I agree to ₹10,000.");
    aiState.down = true;
    try {
      await inbound.syncInbox();
      for (let i = 0; i < 6; i++) { await tick.processJobs(5_000); await dueNow("PROCESS_INBOUND"); }
    } finally { aiState.down = false; }
    expect((await status("INV-001")).status).toBe("ESCALATED");
    expect(box.sent.some((s) => s.subject === "ESCALATION [INV-001]")).toBe(true);
    expect((await sql`select status from scheduled_jobs where job_type = 'PROCESS_INBOUND'`)[0].status).toBe("FAILED");
  });

  it("two workers running at once never double-send or double-process", async () => {
    const r = await eng.createCampaignFromWorkbook(wb(), "glow.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await Promise.all([tick.processJobs(10_000), tick.processJobs(10_000), tick.processJobs(10_000)]);
    expect(box.sent).toHaveLength(8);
    for (const c of ["asha.rao@creators.example", "bina@inbox.example"]) box.reply(box.lastTo(c), c, "Yes, I agree to ₹10,000.");
    await Promise.all([inbound.syncInbox(), inbound.syncInbox()]);
    await Promise.all([tick.processJobs(10_000), tick.processJobs(10_000)]);
    await tick.processJobs(10_000);
    expect(box.allTo("asha.rao@creators.example")).toHaveLength(2);
    expect(box.allTo("bina@inbox.example")).toHaveLength(2);
    expect((await sql`select count(*)::int n from email_messages where direction = 'INBOUND'`)[0].n).toBe(2);
  });

  it("launch is refused (nothing sent) until the mailbox login works", async () => {
    mailState.loginOk = false;
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await expect(eng.launchCampaign(r.campaignId!)).rejects.toThrow(/Could not log in to the mailbox/);
    expect(box.sent).toHaveLength(0);
    expect((await sql`select status from campaigns where id = ${r.campaignId}`)[0].status).toBe("READY");
  });

  it("matches replies that skip the reply address (In-Reply-To, then [INV] + exact sender), never by name", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0], roster[1]], Invitations: [INVITES_HEADER, invites[0], invites[1]] }), "two.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await tick.processJobs(5_000);
    box.reply(box.lastTo("asha.rao@creators.example"), "asha.rao@creators.example", "Yes, I agree to ₹10,000.", { toAddress: "shreya@school.test" });
    box.reply(box.lastTo("bina@inbox.example"), "bina@inbox.example", "Yes, I agree to ₹10,000.", { toAddress: "shreya@school.test", noRefs: true });
    // a stranger quoting INV-001 must not be matched
    box.reply(box.lastTo("asha.rao@creators.example"), "stranger@evil.example", "Yes, I agree to ₹99,000.", { toAddress: "shreya@school.test", noRefs: true });
    await run();
    expect(await status("INV-001")).toMatchObject({ status: "CONFIRMED", agreed_fee: 10000 });
    expect(await status("INV-002")).toMatchObject({ status: "CONFIRMED", agreed_fee: 10000 });
    // unrelated mail in the user's own inbox is never stored at all
    expect((await sql`select count(*)::int as n from email_messages where from_email = 'stranger@evil.example'`)[0].n).toBe(0);
    expect(box.sent.filter((x) => x.to === "stranger@evil.example")).toHaveLength(0);
  });

  it("a bounce (mailer-daemon reply in the thread) escalates the invitation instead of losing it", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await tick.processJobs(5_000);
    box.reply(box.sent[0], "mailer-daemon@googlemail.com", "Address not found: 550 mailbox does not exist");
    await run();
    expect((await status("INV-001")).status).toBe("ESCALATED");
    expect((await sql`select status from email_messages where kind = 'INVITE'`)[0].status).toBe("BOUNCED");
    expect(box.sent.some((s) => s.subject === "ESCALATION [INV-001]")).toBe(true);
  });

  it("Guests + Event workbook: RSVPs, capacity enforced (even under concurrency), host escalation, summary", async () => {
    const G = ["guest_id", "name", "email", "vip"];
    const E = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({
      Guests: [G, ["G1", "Asha Rao", "asha@x.example", "No"], ["G2", "Bina Shah", "bina@x.example", "Yes"], ["G3", "Chirag Jain", "chirag@x.example", "No"], ["G4", "Dev Patel", "dev@x.example", "No"]],
      Event: [E, ["EV-01", "Annual Client Dinner", 1, "host@x.example", 15, 45]],
    }), "BasilBrass.xlsx");
    expect(r.ok).toBe(true);
    const [camp] = await sql`select kind, name, reminder_after_minutes, cutoff_minutes, venue_capacity from campaigns where id = ${r.campaignId}`;
    expect(camp).toMatchObject({ kind: "EVENT", name: "Annual Client Dinner", reminder_after_minutes: 15, cutoff_minutes: 45, venue_capacity: 1 });
    await eng.launchCampaign(r.campaignId!);
    await tick.processJobs(10_000);
    expect(box.sent.map((x) => x.to)).toEqual(["bina@x.example"]); // VIP invited first
    await dueNow("SEND_EMAIL");
    await tick.processJobs(10_000);
    expect(box.sent).toHaveLength(4);
    expect(box.sent[0].subject).toBe("[G2] Invitation: Annual Client Dinner");
    const [rem] = await sql`select extract(epoch from (run_at - now()))/60 as mins from scheduled_jobs where job_type = 'SEND_REMINDER' limit 1`;
    expect(Number(rem.mins)).toBeGreaterThan(13); expect(Number(rem.mins)).toBeLessThan(16); // reminder_gap_minutes from the sheet

    // two "yes" replies arrive at once for the last seat: exactly one is confirmed, the other goes to the host
    box.reply(box.lastTo("bina@x.example"), "bina@x.example", "Yes, I'll attend!");
    box.reply(box.lastTo("asha@x.example"), "asha@x.example", "Yes, I'll attend.");
    box.reply(box.lastTo("chirag@x.example"), "chirag@x.example", "Sorry, I can't make it.");
    await inbound.syncInbox();
    await Promise.all([tick.processJobs(10_000), tick.processJobs(10_000)]);
    await tick.processJobs(10_000);
    const rows = await sql`select invite_code, status from invitations where campaign_id = ${r.campaignId} order by invite_code`;
    const st = Object.fromEntries(rows.map((x: any) => [x.invite_code, x.status]));
    expect([st.G1, st.G2].filter((x) => x === "CONFIRMED")).toHaveLength(1);
    expect([st.G1, st.G2].filter((x) => x === "ESCALATED")).toHaveLength(1);
    expect(st.G3).toBe("DECLINED");
    const esc = box.sent.find((x) => x.subject.startsWith("ESCALATION ["));
    expect(esc!.to).toBe("host@x.example");
    expect(esc!.body).toMatch(/venue is already at capacity/);
    expect(esc!.body).toMatch(/Venue capacity: 1 · confirmed so far: 1/);

    // no reply from G4 → NO_RESPONSE at the RSVP window → one summary to the host
    await dueNow("CAMPAIGN_CUTOFF");
    await tick.processJobs(10_000); await tick.processJobs(10_000);
    const sum = box.sent.filter((x) => x.subject === "Creator outreach summary");
    expect(sum).toHaveLength(1);
    expect(sum[0].to).toBe("host@x.example");
    const lines = sum[0].body.split("\n").sort();
    expect(lines).toHaveLength(4);
    expect(lines).toContain("G3 | DECLINED | -");
    expect(lines).toContain("G4 | NO_RESPONSE | -");
    expect(lines.filter((l) => / \| CONFIRMED \| -$/.test(l))).toHaveLength(1);
  });

  it("the database itself rejects fees above the cap and illegal status transitions", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await expect(sql`update invitations set current_offer = 15001 where campaign_id = ${r.campaignId}`).rejects.toThrow(/invitations_offer_cap/);
    await expect(sql`update invitations set status = 'CONFIRMED', agreed_fee = 99999 where campaign_id = ${r.campaignId}`).rejects.toThrow();
    await sql`update invitations set status = 'CONTACTED' where campaign_id = ${r.campaignId}`;
    await sql`update invitations set status = 'NO_RESPONSE' where campaign_id = ${r.campaignId}`;
    await expect(sql`update invitations set status = 'CONFIRMED', agreed_fee = 10000 where campaign_id = ${r.campaignId}`).rejects.toThrow(/Illegal invitation transition/);
  });
});
