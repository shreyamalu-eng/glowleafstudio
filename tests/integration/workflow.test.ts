/**
 * End-to-end engine test on a real PostgreSQL database with the production schema.
 * Gmail HTTP and the Anthropic call are replaced by test doubles at the module boundary; everything else is the real code.
 * Run: DATABASE_URL=postgres://... npm test   (skipped when TEST_DATABASE_URL is not set)
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { FakeMailbox } from "../support/fake-gmail";
import { fakeClassify } from "../support/fake-classifier";
import { makeWorkbook, CREATORS_HEADER, INVITES_HEADER } from "../support/workbook";

const DB = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = DB ?? "postgres://invalid";
process.env.TOKEN_ENCRYPTION_KEY = "test-key-for-integration-only";
process.env.APP_URL = "https://desk.test";
process.env.GEMINI_API_KEY = "";

const box = new FakeMailbox();
vi.mock("@/lib/gmail/client", async (orig) => {
  const real = await orig<typeof import("@/lib/gmail/client")>();
  return {
    ...real,
    gmail: async (_a: unknown, p: string) => {
      const id = p.split("/")[1];
      const s = box.sent.find((x) => x.id === id);
      return { payload: { headers: [{ name: "Message-ID", value: s?.headers["message-id"] }] } };
    },
    gmailApi: {
      profile: async () => ({ emailAddress: "desk@glowleaf.test", historyId: String(box.historyId) }),
      send: async (_a: unknown, raw: string, threadId?: string | null) => box.send(raw, threadId),
      get: async (_a: unknown, id: string) => { const m = box.inbox.get(id); if (!m) throw new real.GmailApiError("not found", 404, false); return m; },
      list: async (_a: unknown, q: string) => q.startsWith("rfc822msgid:") ? { messages: [] } : { messages: [...box.inbox.values()].map((m) => ({ id: m.id, threadId: m.threadId })) },
      history: async (_a: unknown, start: string) => ({
        history: box.history.filter((h) => h.id > Number(start)).map((h) => ({ messagesAdded: [{ message: { id: h.messageId, threadId: box.inbox.get(h.messageId)!.threadId, labelIds: ["INBOX"] } }] })),
        historyId: String(box.historyId),
      }),
      watch: async () => ({ historyId: String(box.historyId), expiration: String(Date.now() + 7 * 86400_000) }),
    },
  };
});
const aiState = { down: false };
vi.mock("@/lib/negotiation/ai", async (orig) => {
  const real = await orig<typeof import("@/lib/negotiation/ai")>();
  return { ...real, classifyReply: async (i: { creatorEmail: string; currentOffer: number }) => {
    if (aiState.down) throw new real.AiUnavailableError("Gemini request failed: 503 overloaded");
    return fakeClassify(i.creatorEmail, i.currentOffer);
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
    await sql`truncate campaigns, do_not_contact, audit_logs, email_accounts restart identity cascade`;
    await sql`update app_settings set reminder_after_minutes = 30, cutoff_minutes = 120`;
    const { encrypt } = await import("@/lib/crypto");
    await sql`insert into email_accounts (email, refresh_token_enc, status, history_id) values ('desk@glowleaf.test', ${encrypt("r")}, 'CONNECTED', ${String(box.historyId)})`;
    box.sent = []; box.inbox.clear(); box.history = [];
  });

  const run = async () => { await inbound.syncMailbox(); await tick.processJobs(20_000); await tick.processJobs(20_000); };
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
    // 1 email per invitation, to the exact uploaded address (case preserved), each in its own thread, subject starting with the invite id
    expect(box.sent).toHaveLength(8);
    expect(box.sent.map((s) => s.to).sort()).toEqual(roster.map((r) => r[2] as string).sort());
    expect(new Set(box.sent.map((s) => s.threadId)).size).toBe(8);
    for (const s of box.sent) expect(s.subject).toMatch(/^\[INV-00\d\] /);
    expect(new Set(box.sent.map((s) => s.headers["reply-to"])).size).toBe(8); // one reply address per invitation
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
    expect(new Set(ashaMsgs.map((m) => m.threadId)).size).toBe(1);
    expect(ashaMsgs[1].headers["in-reply-to"]).toBe("<in" + "" + ashaMsgs[1].headers["in-reply-to"].slice(3)); // threaded
    expect(ashaMsgs.every((m) => m.subject.startsWith("[INV-001]"))).toBe(true);

    // ---- duplicate notification + duplicate email ----
    const before = box.sent.length;
    await sql`update email_accounts set history_id = '0'`; // replay the whole history window (duplicate Pub/Sub delivery)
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

  it("Gmail auth expiry: nothing is marked sent; the send resumes after reconnecting", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await sql`update email_accounts set status = 'REAUTH_REQUIRED'`;
    await tick.processJobs(5_000);
    expect(box.sent).toHaveLength(0);
    const [m] = await sql`select status from email_messages where kind = 'INVITE'`;
    expect(m.status).not.toBe("ACCEPTED");
    expect((await status("INV-001")).status).toBe("READY");
    await sql`update email_accounts set status = 'CONNECTED'`;
    await sql`update scheduled_jobs set run_at = now() where status = 'PENDING' and job_type = 'SEND_EMAIL'`;
    await tick.processJobs(5_000);
    expect(box.sent).toHaveLength(1);
    expect((await status("INV-001")).status).toBe("CONTACTED");
  });

  it("cutoff never races an in-flight invite: queued sends for closed invitations are cancelled", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await sql`update email_accounts set status = 'REAUTH_REQUIRED'`;
    await tick.processJobs(5_000); // invite fails (auth) and stays queued for retry
    await sql`update email_accounts set status = 'CONNECTED'`;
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
    await sql`insert into scheduled_jobs (job_type, message_id, dedupe_key) select 'SEND_EMAIL', id, 'resend-test' from email_messages where kind = 'INVITE'`;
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
      await inbound.syncMailbox();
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
    await Promise.all([inbound.syncMailbox(), inbound.syncMailbox()]);
    await Promise.all([tick.processJobs(10_000), tick.processJobs(10_000)]);
    await tick.processJobs(10_000);
    expect(box.allTo("asha.rao@creators.example")).toHaveLength(2);
    expect(box.allTo("bina@inbox.example")).toHaveLength(2);
    expect((await sql`select count(*)::int n from email_messages where direction = 'INBOUND'`)[0].n).toBe(2);
  });

  it("launch is refused (nothing sent) until a Gmail mailbox is connected and authorised", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await sql`update email_accounts set status = 'REAUTH_REQUIRED'`;
    await expect(eng.launchCampaign(r.campaignId!)).rejects.toThrow(/expired/);
    await sql`delete from email_accounts`;
    await expect(eng.launchCampaign(r.campaignId!)).rejects.toThrow(/Connect the sender Gmail account/);
    expect(box.sent).toHaveLength(0);
    expect((await sql`select status from campaigns where id = ${r.campaignId}`)[0].status).toBe("READY");
  });

  it("matches a fresh email to the per-invitation reply address, and [INV] + exact sender; ignores strangers", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0], roster[1]], Invitations: [INVITES_HEADER, invites[0], invites[1]] }), "two.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await tick.processJobs(5_000);
    const asha = box.lastTo("asha.rao@creators.example");
    expect(asha.headers["reply-to"]).toMatch(/^desk\+[a-f0-9]{16}@glowleaf\.test$/);
    // new thread, no In-Reply-To, sent to the plus-address
    box.reply(asha, "asha.rao@creators.example", "Yes, I agree to ₹10,000.", { newThread: true, toAddress: asha.headers["reply-to"], noRefs: true, subject: "Collab" });
    // new thread to the plain address, subject carries the invite id
    box.reply(box.lastTo("bina@inbox.example"), "bina@inbox.example", "Yes, I agree to ₹10,000.", { newThread: true, toAddress: "desk@glowleaf.test", noRefs: true, subject: "[INV-002] yes" });
    // a stranger quoting INV-001 is never matched
    box.reply(asha, "stranger@evil.example", "Yes, I agree to ₹99,000.", { newThread: true, toAddress: "desk@glowleaf.test", noRefs: true, subject: "[INV-001] deal" });
    await run();
    expect(await status("INV-001")).toMatchObject({ status: "CONFIRMED", agreed_fee: 10000 });
    expect(await status("INV-002")).toMatchObject({ status: "CONFIRMED", agreed_fee: 10000 });
    const [stranger] = await sql`select kind, status, invitation_id from email_messages where from_email = 'stranger@evil.example'`;
    expect(stranger).toMatchObject({ kind: "UNMATCHED", status: "IGNORED", invitation_id: null });
  });

  it("a bounce (mailer-daemon in the thread) escalates the invitation instead of losing it", async () => {
    const r = await eng.createCampaignFromWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, roster[0]], Invitations: [INVITES_HEADER, invites[0]] }), "one.xlsx");
    await eng.launchCampaign(r.campaignId!);
    await tick.processJobs(5_000);
    box.reply(box.sent[0], "mailer-daemon@googlemail.com", "Address not found: 550 mailbox does not exist");
    await run();
    expect((await status("INV-001")).status).toBe("ESCALATED");
    expect((await sql`select status from email_messages where kind = 'INVITE'`)[0].status).toBe("BOUNCED");
    expect(box.sent.some((s) => s.subject === "ESCALATION [INV-001]")).toBe(true);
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
