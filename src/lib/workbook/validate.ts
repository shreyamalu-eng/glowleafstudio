import * as XLSX from "xlsx";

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
  standardFee: number;
  maxFee: number;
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

export interface WorkbookValidation {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  creators: CreatorRow[];
  invitations: InvitationRow[];
  preview: {
    creatorCount: number;
    invitationCount: number;
    campaigns: string[];
    standardBudget: number;
    maxBudget: number;
    managers: string[];
    recipients: { inviteCode: string; creatorRef: string; name: string; email: string; standardFee: number; maxFee: number }[];
  } | null;
}

type FieldSpec = { key: string; label: string; aliases: string[]; required: boolean };

const CREATOR_FIELDS: FieldSpec[] = [
  { key: "creatorRef", label: "creator_id", aliases: ["creatorid", "id", "creatorcode"], required: true },
  { key: "name", label: "name", aliases: ["name", "creatorname", "fullname"], required: true },
  { key: "email", label: "email", aliases: ["email", "emailaddress", "creatoremail", "emailid"], required: true },
  { key: "niche", label: "niche", aliases: ["niche", "category"], required: false },
  { key: "standardFee", label: "standard_fee", aliases: ["standardfee", "fee", "standardrate"], required: true },
  { key: "maxFee", label: "max_fee", aliases: ["maxfee", "maximumapprovedfee", "maximumfee", "maxapprovedfee", "approvedmaxfee"], required: true },
];

const INVITE_FIELDS: FieldSpec[] = [
  { key: "inviteCode", label: "invite_id", aliases: ["inviteid", "invitationid", "invite"], required: true },
  { key: "creatorRef", label: "creator_id", aliases: ["creatorid", "creatorreference", "creatorref", "creator"], required: true },
  { key: "campaign", label: "campaign", aliases: ["campaign", "campaignname"], required: true },
  { key: "product", label: "product", aliases: ["product", "productname"], required: false },
  { key: "deliverables", label: "deliverables", aliases: ["deliverables", "deliverable"], required: true },
  { key: "postingDeadline", label: "post_deadline", aliases: ["postdeadline", "postingdeadline", "deadline"], required: true },
  { key: "managerEmail", label: "manager_email", aliases: ["manageremail", "brandmanageremail", "manager"], required: true },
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

function findSheet(wb: XLSX.WorkBook, kind: "creators" | "invitations"): string | null {
  const names = wb.SheetNames;
  const tests =
    kind === "creators"
      ? [(n: string) => n === "creators", (n: string) => n === "creatorroster", (n: string) => n.includes("creator") || n.includes("roster")]
      : [(n: string) => n === "invitations", (n: string) => n === "campaigninvitations", (n: string) => n.includes("invit")];
  for (const t of tests) {
    const hit = names.find((n) => t(norm(n)));
    if (hit) return hit;
  }
  return null;
}

function cellString(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return parseDeadline(v) ?? "";
  return String(v).trim();
}

function readSheet(ws: XLSX.WorkSheet, fields: FieldSpec[], sheetName: string, errors: ValidationIssue[]) {
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: true });
  // header = first non-empty row
  let headerIdx = rows.findIndex((r) => Array.isArray(r) && r.some((c) => cellString(c) !== ""));
  if (headerIdx < 0) {
    errors.push({ sheet: sheetName, row: null, field: null, message: `Sheet "${sheetName}" is empty.` });
    return null;
  }
  const header = (rows[headerIdx] as unknown[]).map(norm);
  const colOf: Record<string, number> = {};
  for (const f of fields) {
    const idx = header.findIndex((h) => f.aliases.includes(h));
    if (idx >= 0) colOf[f.key] = idx;
    else if (f.required)
      errors.push({ sheet: sheetName, row: headerIdx + 1, field: f.label, message: `Missing required column "${f.label}" in sheet "${sheetName}".` });
  }
  if (fields.some((f) => f.required && colOf[f.key] === undefined)) return null;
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
  const fail = (): WorkbookValidation => ({ ok: false, errors, warnings, creators: [], invitations: [], preview: null });

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: "array", cellDates: true, dense: false });
  } catch {
    errors.push({ sheet: "-", row: null, field: null, message: "The file could not be read as an Excel workbook (.xlsx or .xls)." });
    return fail();
  }
  if (!wb.SheetNames?.length) {
    errors.push({ sheet: "-", row: null, field: null, message: "The workbook contains no sheets." });
    return fail();
  }

  const cSheet = findSheet(wb, "creators");
  const iSheet = findSheet(wb, "invitations");
  const found = wb.SheetNames.map((n) => `"${n}"`).join(", ");
  if (!cSheet && !iSheet)
    errors.push({ sheet: "Workbook", row: null, field: null,
      message: `This isn't a Glowleaf creator workbook. It needs exactly two sheets, "Creators" (the creator roster) and "Invitations" (the campaign invitations), but this file contains ${found}. Use the Glowleaf input template.` });
  else if (!cSheet)
    errors.push({ sheet: "Creators", row: null, field: null, message: `The "Creators" sheet (creator roster) is missing. This file contains ${found}; it needs "Creators" and "Invitations".` });
  else if (!iSheet)
    errors.push({ sheet: "Invitations", row: null, field: null, message: `The "Invitations" sheet (campaign invitations) is missing. This file contains ${found}; it needs "Creators" and "Invitations".` });
  if (!cSheet || !iSheet || cSheet === iSheet) {
    if (cSheet && cSheet === iSheet) errors.push({ sheet: cSheet, row: null, field: null, message: "Creators and Invitations must be separate sheets." });
    return fail();
  }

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

  if (errors.length) return { ok: false, errors, warnings, creators, invitations, preview: null };

  const recipients = invitations.map((i) => {
    const c = byRef.get(i.creatorRef.toUpperCase())!;
    return { inviteCode: i.inviteCode, creatorRef: c.creatorRef, name: c.name, email: c.email, standardFee: c.standardFee, maxFee: c.maxFee };
  });
  return {
    ok: true, errors, warnings, creators, invitations,
    preview: {
      creatorCount: new Set(recipients.map((r) => r.creatorRef)).size,
      invitationCount: invitations.length,
      campaigns: [...new Set(invitations.map((i) => i.campaign))],
      standardBudget: recipients.reduce((s, r) => s + r.standardFee, 0),
      maxBudget: recipients.reduce((s, r) => s + r.maxFee, 0),
      managers: [...new Set(invitations.map((i) => i.managerEmail.toLowerCase()))],
      recipients,
    },
  };
}
