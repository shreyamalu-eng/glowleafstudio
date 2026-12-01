import * as XLSX from "xlsx";
import { isEventWorkbook, validateEventWorkbook } from "./event";

export interface ValidationIssue {
  sheet: string;
  row: number | null; // spreadsheet row number (header = 1)
  field: string | null;
  message: string;
}

export interface CreatorRow {
  row: number;
  creatorRef: string;
  name: string;
  email: string;
  niche: string | null;
  standardFee: number | null; // null for Event RSVP workbooks (no fees)
  maxFee: number | null;
  vip?: boolean;
}

export interface InvitationRow {
  row: number;
  inviteCode: string;
  creatorRef: string;
  campaign: string;
  product: string | null;
  deliverables: string;
  postingDeadline: string; // YYYY-MM-DD
  managerEmail: string;
}

export interface EventInfo {
  eventId: string;
  name: string;
  capacity: number;
  hostEmail: string;
  reminderGapMinutes: number;
  rsvpWindowMinutes: number;
}

export interface WorkbookValidation {
  ok: boolean;
  /** CREATOR = Creators/Invitations fee-negotiation workbook; EVENT = Guests/Event RSVP workbook. */
  kind: "CREATOR" | "EVENT";
  event?: EventInfo | null;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  creators: CreatorRow[];
  invitations: InvitationRow[];
  preview: {
    creatorCount: number;
    invitationCount: number;
    campaigns: string[];
    standardBudget: number | null;
    maxBudget: number | null;
    managers: string[];
    recipients: { inviteCode: string; creatorRef: string; name: string; email: string; standardFee: number | null; maxFee: number | null; vip?: boolean }[];
    event?: EventInfo;
  } | null;
}

type FieldSpec = { key: string; label: string; aliases: string[]; required: boolean; match: (h: string) => boolean };

const has = (h: string, ...words: string[]) => words.some((w) => h.includes(w));
const PERSON = ["creator", "influencer", "guest", "talent", "partner", "member", "person", "contact", "attendee", "invitee"];
const MONEY = ["fee", "rate", "price", "budget", "cost", "amount", "pay", "compensation", "honorarium", "inr", "rupee"];
// Metrics that contain money-like words but are not fees.
const NOT_MONEY = ["engagement", "follower", "view", "reach", "conversion", "growth", "response", "open", "click"];
const MAXW = ["max", "cap", "ceiling", "limit", "upto", "highest", "approvedmax"];

/**
 * Columns are recognised by meaning, not exact spelling: exact aliases first, then keyword rules.
 * This lets workbooks from different templates (other sheet titles / header wording) be read.
 */
const CREATOR_FIELDS: FieldSpec[] = [
  { key: "creatorRef", label: "creator_id", required: true, aliases: ["creatorid", "id", "creatorcode", "guestid", "influencerid", "talentid", "personid", "contactid", "code"],
    match: (h) => (has(h, ...PERSON) && has(h, "id", "code", "ref", "no", "number")) || h === "id" || h === "sno" || h === "srno" },
  { key: "name", label: "name", required: true, aliases: ["name", "creatorname", "fullname", "guestname", "influencername", "talentname", "contactname"],
    match: (h) => has(h, "name") && !has(h, "user", "handle", "campaign", "event", "product", "manager", "brand") },
  { key: "email", label: "email", required: true, aliases: ["email", "emailaddress", "creatoremail", "emailid", "guestemail", "mail", "contactemail"],
    match: (h) => has(h, "email", "mail") && !has(h, "manager", "brand", "owner", "host", "reportto", "organiser", "organizer", "poc") },
  { key: "niche", label: "niche", required: false, aliases: ["niche", "category", "vertical", "genre", "segment"],
    match: (h) => has(h, "niche", "categor", "vertical", "genre", "segment", "type") },
  { key: "standardFee", label: "standard_fee", required: true, aliases: ["standardfee", "fee", "standardrate", "basefee", "baserate", "rate", "usualfee", "offerfee"],
    match: (h) => has(h, ...MONEY) && !has(h, ...NOT_MONEY) && !has(h, ...MAXW) && !has(h, "approved") },
  { key: "maxFee", label: "max_fee", required: true, aliases: ["maxfee", "maximumapprovedfee", "maximumfee", "maxapprovedfee", "approvedmaxfee", "approvedfee", "feecap", "maxbudget"],
    match: (h) => !has(h, ...NOT_MONEY) && ((has(h, ...MAXW) && (has(h, ...MONEY) || has(h, "approved"))) || h === "approvedfee" || (has(h, "approved") && has(h, ...MONEY))) },
];

const INVITE_FIELDS: FieldSpec[] = [
  { key: "inviteCode", label: "invite_id", required: true, aliases: ["inviteid", "invitationid", "invite", "invid", "invitecode", "rsvpid", "bookingid"],
    match: (h) => (has(h, "invit", "inv", "rsvp", "booking", "request") && has(h, "id", "code", "no", "number", "ref")) },
  { key: "creatorRef", label: "creator_id", required: true, aliases: ["creatorid", "creatorreference", "creatorref", "creator", "guestid", "guest", "influencerid", "talentid", "contactid"],
    match: (h) => has(h, ...PERSON) && !has(h, "name", "email", "mail") },
  { key: "campaign", label: "campaign", required: true, aliases: ["campaign", "campaignname", "event", "eventname", "project", "projectname"],
    match: (h) => has(h, "campaign", "event", "project", "programme", "program", "occasion") && !has(h, "date", "id", "email") },
  { key: "product", label: "product", required: false, aliases: ["product", "productname", "item", "sku"],
    match: (h) => has(h, "product", "item", "sku", "menu", "dish") },
  { key: "deliverables", label: "deliverables", required: true, aliases: ["deliverables", "deliverable", "content", "scope", "requirements", "task", "tasks", "format"],
    match: (h) => has(h, "deliverable", "content", "scope", "requirement", "task", "format", "post", "brief") && !has(h, "date", "deadline", "by") },
  { key: "postingDeadline", label: "post_deadline", required: true, aliases: ["postdeadline", "postingdeadline", "deadline", "duedate", "postby", "postdate", "date", "eventdate", "golivedate"],
    match: (h) => has(h, "deadline", "date", "due", "postby", "golive", "when") },
  { key: "managerEmail", label: "manager_email", required: true, aliases: ["manageremail", "brandmanageremail", "manager", "owneremail", "hostemail", "reportto", "reporttoemail", "pocemail"],
    match: (h) => has(h, "manager", "owner", "host", "reportto", "organiser", "organizer", "poc", "brand") && (has(h, "email", "mail") || !has(h, "name")) },
];

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export function isValidEmail(e: string): boolean {
  return e.length <= 254 && EMAIL_RE.test(e) && !e.includes("..") && /\.[A-Za-z]{2,}$/.test(e);
}

export function cleanEmail(v: unknown): string {
  return String(v ?? "").trim().replace(/^mailto:/i, "").trim();
}

export function parseFee(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/(rs\.?|inr|₹|,|\s)/gi, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

export function parseDeadline(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return null;
    // SheetJS produces local-midnight dates; use local components
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  }
  if (typeof v === "number") {
    const d = XLSX.SSF.parse_date_code(v);
    if (!d || !d.y) return null;
    return `${d.y}-${pad(d.m)}-${pad(d.d)}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]; // Indian DD/MM/YYYY
  else {
    const t = Date.parse(s);
    if (isNaN(t)) return null;
    const dt = new Date(t);
    [y, mo, d] = [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
  }
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

function headerCandidates(ws: XLSX.WorkSheet): string[][] {
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
  return rows.slice(0, 10).map((r) => (r as unknown[]).map(norm));
}

/** Maps header cells to fields: exact aliases first, then keyword rules; each column is used once. */
function mapColumns(header: string[], fields: FieldSpec[]): Record<string, number> {
  const used = new Set<number>();
  const colOf: Record<string, number> = {};
  for (const pass of ["alias", "rule"] as const) {
    for (const f of fields) {
      if (colOf[f.key] !== undefined) continue;
      const idx = header.findIndex((h, i) => !used.has(i) && h !== "" && (pass === "alias" ? f.aliases.includes(h) : f.match(h)));
      if (idx >= 0) { colOf[f.key] = idx; used.add(idx); }
    }
  }
  return colOf;
}

/** How well a sheet's best header row fits a field set (number of required fields found). */
function fit(ws: XLSX.WorkSheet, fields: FieldSpec[]): { score: number; headerIdx: number } {
  let best = { score: -1, headerIdx: 0 };
  headerCandidates(ws).forEach((h, i) => {
    const cols = mapColumns(h, fields);
    const score = fields.filter((f) => f.required && cols[f.key] !== undefined).length;
    if (score > best.score) best = { score, headerIdx: i };
  });
  return best;
}

/** Finds the roster / invitations sheets by name, or else by which sheet's columns fit best. */
function findSheets(wb: XLSX.WorkBook): { creators: string | null; invitations: string | null } {
  const names = wb.SheetNames;
  const byName = (tests: ((n: string) => boolean)[]) => { for (const t of tests) { const hit = names.find((n) => t(norm(n))); if (hit) return hit; } return null; };
  let creators = byName([(n) => n === "creators", (n) => n === "creatorroster", (n) => n.includes("creator") || n.includes("roster")]);
  let invitations = byName([(n) => n === "invitations", (n) => n === "campaigninvitations", (n) => n.includes("invit")]);
  const needC = CREATOR_FIELDS.filter((f) => f.required).length;
  const needI = INVITE_FIELDS.filter((f) => f.required).length;
  if (!creators || !invitations) {
    const scored = names.map((n) => ({ n, c: fit(wb.Sheets[n], CREATOR_FIELDS).score, i: fit(wb.Sheets[n], INVITE_FIELDS).score }));
    if (!creators) {
      const pick = scored.filter((x) => x.n !== invitations && x.c >= needC - 1).sort((a, b) => b.c - b.i - (a.c - a.i))[0];
      creators = pick?.n ?? null;
    }
    if (!invitations) {
      const pick = scored.filter((x) => x.n !== creators && x.i >= needI - 2).sort((a, b) => b.i - b.c - (a.i - a.c))[0];
      invitations = pick?.n ?? null;
    }
  }
  return { creators, invitations };
}

function cellString(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return parseDeadline(v) ?? "";
  return String(v).trim();
}

function readSheet(ws: XLSX.WorkSheet, fields: FieldSpec[], sheetName: string, errors: ValidationIssue[]) {
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: true });
  const firstNonEmpty = rows.findIndex((r) => Array.isArray(r) && r.some((c) => cellString(c) !== ""));
  if (firstNonEmpty < 0) {
    errors.push({ sheet: sheetName, row: null, field: null, message: `Sheet "${sheetName}" is empty.` });
    return null;
  }
  // The header is the row (among the first 10 non-empty rows) whose cells best match the expected columns.
  let headerIdx = firstNonEmpty;
  let bestScore = -1;
  for (let i = firstNonEmpty, seen = 0; i < rows.length && seen < 10; i++) {
    const r = (rows[i] ?? []) as unknown[];
    if (!r.some((c) => cellString(c) !== "")) continue;
    seen++;
    const cols = mapColumns(r.map(norm), fields);
    const score = Object.keys(cols).length;
    if (score > bestScore) { bestScore = score; headerIdx = i; }
  }
  const rawHeader = (rows[headerIdx] as unknown[]).map((c) => cellString(c));
  const colOf = mapColumns(rawHeader.map(norm), fields);
  const missing = fields.filter((f) => f.required && colOf[f.key] === undefined);
  for (const f of missing)
    errors.push({ sheet: sheetName, row: headerIdx + 1, field: f.label,
      message: `Sheet "${sheetName}" has no column for ${f.label.replace(/_/g, " ")}. Columns found: ${rawHeader.filter(Boolean).join(", ") || "(none)"}.` });
  if (missing.length) return null;
  const out: { row: number; values: Record<string, unknown> }[] = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = (rows[i] ?? []) as unknown[];
    if (!r.some((c) => cellString(c) !== "")) continue; // skip blank rows
    const values: Record<string, unknown> = {};
    for (const f of fields) values[f.key] = colOf[f.key] === undefined ? null : r[colOf[f.key]];
    out.push({ row: i + 1, values });
  }
  return out;
}

export function validateWorkbook(buf: ArrayBuffer | Buffer | Uint8Array, opts: { today?: string } = {}): WorkbookValidation {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const fail = (): WorkbookValidation => ({ ok: false, kind: "CREATOR", errors, warnings, creators: [], invitations: [], preview: null });

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: "array", cellDates: true, dense: false });
  } catch {
    errors.push({ sheet: "-", row: null, field: null, message: "The file could not be read as an Excel workbook (.xlsx or .xls)." });
    return fail();
  }
  // Guests + Event workbooks (event RSVP format) are a fixed, first-class input.
  if (wb.SheetNames?.length && isEventWorkbook(wb)) return validateEventWorkbook(wb, opts);
  if (!wb.SheetNames?.length) {
    errors.push({ sheet: "-", row: null, field: null, message: "The workbook contains no sheets." });
    return fail();
  }

  const { creators: cSheet, invitations: iSheet } = findSheets(wb);
  const found = wb.SheetNames.map((n) => `"${n}"`).join(", ");
  if (!cSheet && !iSheet)
    errors.push({ sheet: "Workbook", row: null, field: null,
      message: `Couldn't find the creator roster or the invitations in this workbook (sheets: ${found}). It needs one sheet with each creator's ID, name, email, standard fee and maximum fee, and one with each invitation's ID, creator, campaign, deliverables, posting deadline and manager email.` });
  else if (!cSheet)
    errors.push({ sheet: "Roster", row: null, field: null, message: `Couldn't find the creator roster (a sheet with creator ID, name, email, standard fee and maximum fee). Sheets in this file: ${found}.` });
  else if (!iSheet)
    errors.push({ sheet: "Invitations", row: null, field: null, message: `Couldn't find the invitations (a sheet with invite ID, creator, campaign, deliverables, posting deadline and manager email). Sheets in this file: ${found}.` });
  if (!cSheet || !iSheet) return fail();

  const cRows = readSheet(wb.Sheets[cSheet], CREATOR_FIELDS, cSheet, errors);
  const iRows = readSheet(wb.Sheets[iSheet], INVITE_FIELDS, iSheet, errors);
  if (!cRows || !iRows) return fail();
  if (cRows.length === 0) errors.push({ sheet: cSheet, row: null, field: null, message: "The Creators sheet has no creator rows." });
  if (iRows.length === 0) errors.push({ sheet: iSheet, row: null, field: null, message: "The Invitations sheet has no invitation rows." });

  // ---- creators ----
  const creators: CreatorRow[] = [];
  const byRef = new Map<string, CreatorRow>();
  const seenRef = new Map<string, number>();
  const seenEmail = new Map<string, string>();
  for (const { row, values: v } of cRows) {
    const e = (field: string, message: string) => errors.push({ sheet: cSheet, row, field, message: `Row ${row}: ${message}` });
    const ref = cellString(v.creatorRef);
    const name = cellString(v.name);
    const email = cleanEmail(v.email);
    const std = parseFee(v.standardFee);
    const max = parseFee(v.maxFee);
    let rowOk = true;
    if (!ref) { e("creator_id", "creator_id is empty."); rowOk = false; }
    else if (seenRef.has(ref.toUpperCase())) { e("creator_id", `Duplicate creator_id "${ref}" (also on row ${seenRef.get(ref.toUpperCase())}).`); rowOk = false; }
    if (!name) { e("name", `Creator ${ref || "(no id)"} has no name.`); rowOk = false; }
    if (!email) { e("email", `Creator ${ref || "(no id)"} has no email address.`); rowOk = false; }
    else if (!isValidEmail(email)) { e("email", `Creator ${ref || "(no id)"} has an invalid email address "${email}".`); rowOk = false; }
    if (std === null) { e("standard_fee", `Creator ${ref} has a missing or non-numeric standard_fee ("${cellString(v.standardFee)}").`); rowOk = false; }
    else if (std <= 0) { e("standard_fee", `Creator ${ref} standard_fee must be greater than 0.`); rowOk = false; }
    if (max === null) { e("max_fee", `Creator ${ref} has a missing or non-numeric max_fee ("${cellString(v.maxFee)}").`); rowOk = false; }
    else if (max <= 0) { e("max_fee", `Creator ${ref} max_fee must be greater than 0.`); rowOk = false; }
    if (std !== null && max !== null && max < std) { e("max_fee", `Creator ${ref} max_fee (${max}) is lower than standard_fee (${std}).`); rowOk = false; }
    if (ref) seenRef.set(ref.toUpperCase(), row);
    if (email && isValidEmail(email)) {
      const k = email.toLowerCase();
      if (seenEmail.has(k) && seenEmail.get(k) !== ref)
        warnings.push({ sheet: cSheet, row, field: "email", message: `Row ${row}: email ${email} is shared with creator ${seenEmail.get(k)}.` });
      seenEmail.set(k, ref);
    }
    if (rowOk) {
      const c: CreatorRow = { row, creatorRef: ref, name, email, niche: cellString(v.niche) || null, standardFee: std!, maxFee: max! };
      creators.push(c);
      byRef.set(ref.toUpperCase(), c);
    }
  }

  // ---- invitations ----
  const invitations: InvitationRow[] = [];
  const seenInvite = new Map<string, number>();
  const creatorInviteCount = new Map<string, number>();
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  for (const { row, values: v } of iRows) {
    const e = (field: string, message: string) => errors.push({ sheet: iSheet, row, field, message: `Row ${row}: ${message}` });
    const code = cellString(v.inviteCode);
    const ref = cellString(v.creatorRef);
    const campaign = cellString(v.campaign);
    const deliverables = cellString(v.deliverables);
    const deadlineRaw = v.postingDeadline;
    const deadline = parseDeadline(deadlineRaw);
    const manager = cleanEmail(v.managerEmail);
    let rowOk = true;
    if (!code) { e("invite_id", "invite_id is empty."); rowOk = false; }
    else if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/.test(code)) { e("invite_id", `invite_id "${code}" may only contain letters, digits, "-" and "_".`); rowOk = false; }
    else if (seenInvite.has(code.toUpperCase())) { e("invite_id", `Duplicate invite_id "${code}" (also on row ${seenInvite.get(code.toUpperCase())}).`); rowOk = false; }
    if (code) seenInvite.set(code.toUpperCase(), row);
    const label = code || "(no invite id)";
    if (!ref) { e("creator_id", `Invitation ${label} has no creator reference.`); rowOk = false; }
    else if (!seenRef.has(ref.toUpperCase())) { e("creator_id", `Invitation ${label} refers to creator "${ref}", who is not on the Creators sheet.`); rowOk = false; }
    else if (!byRef.has(ref.toUpperCase())) { e("creator_id", `Invitation ${label} refers to creator "${ref}", whose roster row has errors.`); rowOk = false; }
    if (!campaign) { e("campaign", `Invitation ${label} has no campaign.`); rowOk = false; }
    if (!deliverables) { e("deliverables", `Invitation ${label} has no deliverables.`); rowOk = false; }
    if (deadlineRaw === null || deadlineRaw === undefined || cellString(deadlineRaw) === "") { e("post_deadline", `Invitation ${label} has no posting deadline.`); rowOk = false; }
    else if (!deadline) { e("post_deadline", `Invitation ${label} has an invalid posting deadline "${cellString(deadlineRaw)}" (use YYYY-MM-DD).`); rowOk = false; }
    else if (deadline < today) warnings.push({ sheet: iSheet, row, field: "post_deadline", message: `Row ${row}: invitation ${label} posting deadline ${deadline} is in the past.` });
    if (!manager) { e("manager_email", `Invitation ${label} has no manager email.`); rowOk = false; }
    else if (!isValidEmail(manager)) { e("manager_email", `Invitation ${label} has an invalid manager email "${manager}".`); rowOk = false; }
    if (rowOk) {
      const n = (creatorInviteCount.get(ref.toUpperCase()) ?? 0) + 1;
      creatorInviteCount.set(ref.toUpperCase(), n);
      if (n > 1) warnings.push({ sheet: iSheet, row, field: "creator_id", message: `Row ${row}: creator ${ref} has more than one invitation in this workbook.` });
      invitations.push({
        row, inviteCode: code, creatorRef: byRef.get(ref.toUpperCase())!.creatorRef, campaign,
        product: cellString(v.product) || null, deliverables, postingDeadline: deadline!, managerEmail: manager,
      });
    }
  }

  if (errors.length) return { ok: false, kind: "CREATOR", errors, warnings, creators, invitations, preview: null };

  const recipients = invitations.map((i) => {
    const c = byRef.get(i.creatorRef.toUpperCase())!;
    return { inviteCode: i.inviteCode, creatorRef: c.creatorRef, name: c.name, email: c.email, standardFee: c.standardFee, maxFee: c.maxFee };
  });
  return {
    ok: true, kind: "CREATOR", errors, warnings, creators, invitations,
    preview: {
      creatorCount: new Set(recipients.map((r) => r.creatorRef)).size,
      invitationCount: invitations.length,
      campaigns: [...new Set(invitations.map((i) => i.campaign))],
      standardBudget: recipients.reduce((s, r) => s + (r.standardFee ?? 0), 0),
      maxBudget: recipients.reduce((s, r) => s + (r.maxFee ?? 0), 0),
      managers: [...new Set(invitations.map((i) => i.managerEmail.toLowerCase()))],
      recipients,
    },
  };
}
