import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { validateWorkbook, parseDeadline, parseFee, isValidEmail } from "@/lib/workbook/validate";
import { CREATORS_HEADER, INVITES_HEADER, makeWorkbook, templateWorkbook } from "../support/workbook";

const TODAY = { today: "2026-12-01" };
const fields = (v: ReturnType<typeof validateWorkbook>) => v.errors.map((e) => e.field);

describe("workbook validation", () => {
  it("1. accepts a valid workbook and extracts exact recipient addresses", () => {
    const v = validateWorkbook(templateWorkbook(), TODAY);
    expect(v.ok).toBe(true);
    expect(v.preview!.recipients.map((r) => r.email)).toEqual(["riya.kapoor@example.com", "arjun.m@example.org"]);
    expect(v.preview!.standardBudget).toBe(18000);
    expect(v.preview!.maxBudget).toBe(26000);
    expect(v.invitations[0]).toMatchObject({ inviteCode: "INV-001", postingDeadline: "2026-12-15", managerEmail: "manager@example.com" });
  });

  it("accepts the provided Glowleaf input template unchanged", () => {
    const p = path.join(__dirname, "../fixtures/Glowleaf_Input_Template.xlsx");
    const v = validateWorkbook(fs.readFileSync(p), TODAY);
    expect(v.ok).toBe(true);
    expect(v.preview!.recipients).toEqual([{ inviteCode: "INV-001", creatorRef: "C001", name: "Riya Kapoor", email: "riya.kapoor@example.com", standardFee: 10000, maxFee: 14000 }]);
  });

  it("2. blocks a workbook with a missing sheet", () => {
    const v = validateWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER, ["C001", "A", "a@x.com", "", 1, 2]] }), TODAY);
    expect(v.ok).toBe(false);
    expect(v.errors[0].message).toMatch(/Couldn't find the invitations/);
  });

  it("3. blocks a creator with no email, naming row and field", () => {
    const v = validateWorkbook(templateWorkbook({ creators: [["C001", "Riya", "", "Skin", 10000, 14000], ["C002", "Arjun", "a@b.com", "", 1, 2]] }), TODAY);
    expect(v.ok).toBe(false);
    expect(v.errors.find((e) => e.field === "email")).toMatchObject({ sheet: "Creators", row: 2 });
    expect(v.errors.some((e) => e.message.includes("C001 has no email"))).toBe(true);
  });

  it("4. blocks an invitation with no manager email", () => {
    const v = validateWorkbook(templateWorkbook({ invites: [["INV-001", "C001", "X", "1 Reel", "2026-12-15", ""]] }), TODAY);
    expect(v.ok).toBe(false);
    expect(v.errors.find((e) => e.field === "manager_email")).toMatchObject({ sheet: "Invitations", row: 2 });
  });

  it("5. blocks an invitation for a creator not on the roster", () => {
    const v = validateWorkbook(templateWorkbook({ invites: [["INV-001", "C999", "X", "1 Reel", "2026-12-15", "m@x.com"]] }), TODAY);
    expect(v.ok).toBe(false);
    expect(v.errors[0].message).toMatch(/creator "C999", who is not on the Creators sheet/);
  });

  it("6. blocks duplicate invite IDs", () => {
    const v = validateWorkbook(templateWorkbook({ invites: [
      ["INV-001", "C001", "X", "1 Reel", "2026-12-15", "m@x.com"], ["INV-001", "C002", "X", "1 Reel", "2026-12-15", "m@x.com"]] }), TODAY);
    expect(v.ok).toBe(false);
    expect(v.errors[0]).toMatchObject({ field: "invite_id", row: 3 });
  });

  it("blocks duplicate creator IDs, bad fees and max below standard", () => {
    const v = validateWorkbook(templateWorkbook({ creators: [
      ["C001", "A", "a@x.com", "", 10000, 9000], ["C001", "B", "b@x.com", "", "ten", 2], ["C003", "C", "c@x.com", "", -5, 10]] }), TODAY);
    expect(v.ok).toBe(false);
    expect(fields(v)).toEqual(expect.arrayContaining(["max_fee", "creator_id", "standard_fee"]));
  });

  it("blocks invalid emails, missing deliverables/campaign and invalid deadlines", () => {
    const v = validateWorkbook(templateWorkbook({
      creators: [["C001", "A", "not-an-email", "", 1000, 2000], ["C002", "B", "b@x.com", "", 1000, 2000]],
      invites: [["INV-002", "C002", "", "", "31/02/2026", "boss@@x.com"]] }), TODAY);
    expect(v.ok).toBe(false);
    expect(fields(v)).toEqual(expect.arrayContaining(["email", "campaign", "deliverables", "post_deadline", "manager_email"]));
  });

  it("accepts the spec's column naming and alternate sheet names", () => {
    const buf = makeWorkbook({
      "Creator Roster": [["Creator ID", "Creator Name", "Email", "Niche", "Standard Fee", "Maximum Approved Fee"], ["C1", "Neha", "neha@example.in", "Beauty", "₹10,000", "15,000"]],
      "Campaign Invitations": [["Invite ID", "Creator Reference", "Campaign", "Product", "Deliverables", "Posting Deadline", "Brand Manager Email"],
        ["INV-9", "C1", "Monsoon", "SPF 50", "2 Reels", new Date(2026, 11, 20), "bm@example.in"]],
    });
    const v = validateWorkbook(buf, TODAY);
    expect(v.ok).toBe(true);
    expect(v.invitations[0]).toMatchObject({ product: "SPF 50", postingDeadline: "2026-12-20" });
    expect(v.creators[0]).toMatchObject({ standardFee: 10000, maxFee: 15000 });
  });

  it("reads legacy .xls files", () => {
    const wb = templateWorkbook();
    const XLSX = require("xlsx");
    const xls = XLSX.write(XLSX.read(wb), { type: "buffer", bookType: "biff8" });
    expect(validateWorkbook(xls, TODAY).ok).toBe(true);
  });

  it("accepts a workbook with different sheet names and header wording (detected by content)", () => {
    const buf = makeWorkbook({
      Guests: [["Influencer ID", "Full Name", "Contact Email", "Category", "Base Rate (INR)", "Approved Cap (INR)"],
        ["G1", "Neha Rao", "neha@example.in", "Beauty", "₹9,000", 12000], ["G2", "Ravi K", "ravi@example.in", "Food", 7000, 9000]],
      Event: [["Invitation No", "Guest ID", "Event", "Content", "Due Date", "Report to (email)"],
        ["BB-01", "G1", "Basil Brass Launch", "1 Reel", "2026-12-20", "owner@basilbrass.in"],
        ["BB-02", "G2", "Basil Brass Launch", "2 Stories", "20/12/2026", "owner@basilbrass.in"]],
    });
    const v = validateWorkbook(buf, TODAY);
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.preview!.recipients.map((r) => [r.inviteCode, r.email, r.standardFee, r.maxFee])).toEqual([
      ["BB-01", "neha@example.in", 9000, 12000], ["BB-02", "ravi@example.in", 7000, 9000]]);
    expect(v.invitations[1].postingDeadline).toBe("2026-12-20");
    expect(v.invitations[0].managerEmail).toBe("owner@basilbrass.in");
  });

  it("ignores metric columns like Followers / Engagement Rate when finding fees", () => {
    const buf = makeWorkbook({
      Roster: [["Creator ID", "Name", "Followers", "Engagement Rate", "Email", "Standard Fee", "Max Fee"], ["C1", "A B", 120000, "4.2%", "a@b.co", 10000, 14000]],
      Invites: [INVITES_HEADER, ["I-1", "C1", "Camp", "1 Reel", "2026-12-20", "m@b.co"]],
    });
    const v = validateWorkbook(buf, TODAY);
    expect(v.ok).toBe(true);
    expect(v.creators[0]).toMatchObject({ standardFee: 10000, maxFee: 14000, email: "a@b.co" });
  });

  it("finds the header row below a title row", () => {
    const buf = makeWorkbook({
      Sheet1: [["Creator roster - December"], [], CREATORS_HEADER, ["C1", "A B", "a@b.co", "", 1000, 2000]],
      Sheet2: [["Invites"], INVITES_HEADER, ["I-1", "C1", "Camp", "1 Reel", "2026-12-20", "m@b.co"]],
    });
    expect(validateWorkbook(buf, TODAY).ok).toBe(true);
  });

  it("explains a workbook that has neither a roster nor invitations, listing what it found", () => {
    const v = validateWorkbook(makeWorkbook({ Guests: [["name"], ["A"]], Event: [["date"], ["2026-12-01"]] }), TODAY);
    expect(v.ok).toBe(false);
    expect(v.errors).toHaveLength(1);
    expect(v.errors[0].message).toMatch(/Couldn't find the creator roster or the invitations.*"Guests", "Event"/);
  });

  it("rejects non-Excel content and empty sheets without throwing", () => {
    expect(validateWorkbook(Buffer.from("%PDF-1.4 hello"), TODAY).ok).toBe(false);
    expect(validateWorkbook(makeWorkbook({ Creators: [CREATORS_HEADER], Invitations: [INVITES_HEADER] }), TODAY).ok).toBe(false);
  });

  it("missing column is reported against the header row", () => {
    const v = validateWorkbook(makeWorkbook({ Creators: [["creator_id", "name", "niche", "standard_fee", "max_fee"]], Invitations: [INVITES_HEADER] }), TODAY);
    expect(v.errors[0]).toMatchObject({ field: "email", row: 1 });
    expect(v.errors[0].message).toMatch(/Columns found: creator_id, name, niche, standard_fee, max_fee/);
  });

  it("parses fees, dates and emails", () => {
    expect(parseFee("₹12,500")).toBe(12500);
    expect(parseFee("abc")).toBeNull();
    expect(parseDeadline("15-12-2026")).toBe("2026-12-15");
    expect(parseDeadline("2026-02-30")).toBeNull();
    expect(isValidEmail("first.last+tag@sub.domain.co.in")).toBe(true);
    expect(isValidEmail("a@b")).toBe(false);
  });
});
