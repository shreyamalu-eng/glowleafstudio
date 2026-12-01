import * as XLSX from "xlsx";
import { cleanEmail, isValidEmail, parseFee, type CreatorRow, type EventInfo, type InvitationRow, type ValidationIssue, type WorkbookValidation } from "./validate";

/**
 * Event RSVP workbook (fixed format):
 *   Sheet "Guests": guest_id, name, email, vip
 *   Sheet "Event":  event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes
 * Each guest becomes one invitation (invite ID = guest_id) to the single event. The host receives escalations and the
 * summary; reminder and cutoff timings come from the Event row. Sheets are found by name or, failing that, by columns.
 */
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const str = (v: unknown) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());

const GUEST_COLS = { guestId: ["guestid", "id", "guestcode"], name: ["name", "guestname", "fullname"], email: ["email", "guestemail", "emailaddress"], vip: ["vip", "isvip", "vipguest"] };
const EVENT_COLS = {
  eventId: ["eventid", "id"], name: ["eventname", "name", "event"], capacity: ["venuecapacity", "capacity", "seats"],
  hostEmail: ["hostemail", "host", "manageremail", "organiseremail", "organizeremail"],
  reminderGap: ["remindergapminutes", "remindergap", "reminderminutes", "reminderafterminutes"],
  rsvpWindow: ["rsvpwindowminutes", "rsvpwindow", "rsvpminutes", "cutoffminutes"],
};

function rowsOf(ws: XLSX.WorkSheet) {
  return XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: true });
}
function headerMap(header: unknown[], spec: Record<string, string[]>) {
  const h = header.map(norm);
  const out: Record<string, number> = {};
  for (const [k, aliases] of Object.entries(spec)) {
    const i = h.findIndex((x) => aliases.includes(x));
    if (i >= 0) out[k] = i;
  }
  return out;
}
function firstRow(ws: XLSX.WorkSheet) {
  const rows = rowsOf(ws);
  const idx = rows.findIndex((r) => Array.isArray(r) && r.some((c) => str(c) !== ""));
  return { rows, idx };
}
function looksLike(ws: XLSX.WorkSheet, spec: Record<string, string[]>, need: string[]) {
  const { rows, idx } = firstRow(ws);
  if (idx < 0) return false;
  const m = headerMap(rows[idx] as unknown[], spec);
  return need.every((k) => m[k] !== undefined);
}

function findSheets(wb: XLSX.WorkBook) {
  const byName = (test: (n: string) => boolean) => wb.SheetNames.find((n) => test(norm(n))) ?? null;
  // A sheet only counts if its columns fit; the name just breaks ties (so a creator roster named "Guests" isn't misread).
  const isGuests = (n: string) => looksLike(wb.Sheets[n], GUEST_COLS, ["guestId", "email"]) && (looksLike(wb.Sheets[n], GUEST_COLS, ["vip"]) || norm(n).includes("guest"));
  const isEvent = (n: string) => looksLike(wb.Sheets[n], EVENT_COLS, ["eventId", "hostEmail"]);
  const guests = byName((n) => ["guests", "guest", "guestlist"].includes(n) && isGuests(wb.SheetNames.find((x) => norm(x) === n)!))
    ?? wb.SheetNames.find(isGuests) ?? null;
  const event = byName((n) => ["event", "events", "eventdetails"].includes(n) && isEvent(wb.SheetNames.find((x) => norm(x) === n)!))
    ?? wb.SheetNames.find((n) => n !== guests && isEvent(n)) ?? null;
  return { guests, event };
}

/** True when the workbook is in the Guests/Event RSVP format (by sheet names or by their columns). */
export function isEventWorkbook(wb: XLSX.WorkBook): boolean {
  const { guests, event } = findSheets(wb);
  return Boolean(guests && event && guests !== event);
}

const parseVip = (v: unknown): boolean | null => {
  const t = norm(v);
  if (t === "" || ["no", "n", "false", "0", "regular", "standard"].includes(t)) return false;
  if (["yes", "y", "true", "1", "vip"].includes(t)) return true;
  return null;
};

export function validateEventWorkbook(wb: XLSX.WorkBook, opts: { today?: string } = {}): WorkbookValidation {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const fail = (): WorkbookValidation => ({ ok: false, kind: "EVENT", errors, warnings, creators: [], invitations: [], preview: null, event: null });
  const { guests: gName, event: eName } = findSheets(wb);
  if (!gName || !eName) {
    errors.push({ sheet: "Workbook", row: null, field: null, message: `An event workbook needs a "Guests" sheet and an "Event" sheet. Sheets found: ${wb.SheetNames.map((n) => `"${n}"`).join(", ")}.` });
    return fail();
  }

  // ---- Event (exactly one row) ----
  const ev = firstRow(wb.Sheets[eName]);
  const em = ev.idx >= 0 ? headerMap(ev.rows[ev.idx] as unknown[], EVENT_COLS) : {};
  const evLabels: Record<string, string> = { eventId: "event_id", name: "event_name", capacity: "venue_capacity", hostEmail: "host_email", reminderGap: "reminder_gap_minutes", rsvpWindow: "rsvp_window_minutes" };
  for (const k of Object.keys(EVENT_COLS)) if (em[k] === undefined)
    errors.push({ sheet: eName, row: ev.idx >= 0 ? ev.idx + 1 : null, field: evLabels[k], message: `Sheet "${eName}" is missing the "${evLabels[k]}" column.` });
  const evRows = ev.idx >= 0 ? ev.rows.slice(ev.idx + 1).map((r, i) => ({ row: ev.idx + 2 + i, r: (r ?? []) as unknown[] })).filter(({ r }) => r.some((c) => str(c) !== "")) : [];
  let event: EventInfo | null = null;
  if (!errors.length) {
    if (evRows.length === 0) errors.push({ sheet: eName, row: null, field: null, message: `Sheet "${eName}" has no event row.` });
    else if (evRows.length > 1) errors.push({ sheet: eName, row: evRows[1].row, field: null, message: `Sheet "${eName}" has ${evRows.length} events. Upload one event per workbook.` });
    else {
      const { row, r } = evRows[0];
      const e = (field: string, message: string) => errors.push({ sheet: eName, row, field, message: `Row ${row}: ${message}` });
      const eventId = str(r[em.eventId]);
      const name = str(r[em.name]);
      const capacity = parseFee(r[em.capacity]);
      const host = cleanEmail(r[em.hostEmail]);
      const gap = parseFee(r[em.reminderGap]);
      const window = parseFee(r[em.rsvpWindow]);
      if (!eventId) e("event_id", "event_id is empty.");
      if (!name) e("event_name", "event_name is empty.");
      if (capacity === null || !Number.isInteger(capacity) || capacity < 1) e("venue_capacity", `venue_capacity must be a whole number of at least 1 (got "${str(r[em.capacity])}").`);
      if (!host) e("host_email", "host_email is empty.");
      else if (!isValidEmail(host)) e("host_email", `host_email "${host}" is not a valid email address.`);
      if (gap === null || gap < 1 || gap > 1440) e("reminder_gap_minutes", `reminder_gap_minutes must be between 1 and 1440 (got "${str(r[em.reminderGap])}").`);
      if (window === null || window < 5 || window > 10080) e("rsvp_window_minutes", `rsvp_window_minutes must be between 5 and 10080 (got "${str(r[em.rsvpWindow])}").`);
      if (gap !== null && window !== null && gap >= window) e("reminder_gap_minutes", `reminder_gap_minutes (${gap}) must be shorter than rsvp_window_minutes (${window}), or the reminder would come after the RSVP window closes.`);
      if (!errors.length) event = { eventId, name, capacity: capacity!, hostEmail: host, reminderGapMinutes: Math.round(gap!), rsvpWindowMinutes: Math.round(window!) };
    }
  }

  // ---- Guests ----
  const gs = firstRow(wb.Sheets[gName]);
  const gm = gs.idx >= 0 ? headerMap(gs.rows[gs.idx] as unknown[], GUEST_COLS) : {};
  const gLabels: Record<string, string> = { guestId: "guest_id", name: "name", email: "email", vip: "vip" };
  for (const k of ["guestId", "name", "email"]) if (gm[k] === undefined)
    errors.push({ sheet: gName, row: gs.idx >= 0 ? gs.idx + 1 : null, field: gLabels[k], message: `Sheet "${gName}" is missing the "${gLabels[k]}" column.` });
  const creators: CreatorRow[] = [];
  if (gm.guestId !== undefined && gm.name !== undefined && gm.email !== undefined) {
    const seenId = new Map<string, number>();
    const seenEmail = new Map<string, string>();
    for (let i = gs.idx + 1; i < gs.rows.length; i++) {
      const r = (gs.rows[i] ?? []) as unknown[];
      if (!r.some((c) => str(c) !== "")) continue;
      const row = i + 1;
      const e = (field: string, message: string) => errors.push({ sheet: gName, row, field, message: `Row ${row}: ${message}` });
      const id = str(r[gm.guestId]);
      const name = str(r[gm.name]);
      const email = cleanEmail(r[gm.email]);
      const vip = gm.vip === undefined ? false : parseVip(r[gm.vip]);
      let ok = true;
      if (!id) { e("guest_id", "guest_id is empty."); ok = false; }
      else if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/.test(id)) { e("guest_id", `guest_id "${id}" may only contain letters, digits, "-" and "_".`); ok = false; }
      else if (seenId.has(id.toUpperCase())) { e("guest_id", `Duplicate guest_id "${id}" (also on row ${seenId.get(id.toUpperCase())}).`); ok = false; }
      if (id) seenId.set(id.toUpperCase(), row);
      if (!name) { e("name", `Guest ${id || "(no id)"} has no name.`); ok = false; }
      if (!email) { e("email", `Guest ${id || "(no id)"} has no email address.`); ok = false; }
      else if (!isValidEmail(email)) { e("email", `Guest ${id || "(no id)"} has an invalid email address "${email}".`); ok = false; }
      else {
        const k = email.toLowerCase();
        if (seenEmail.has(k)) warnings.push({ sheet: gName, row, field: "email", message: `Row ${row}: ${email} is also used by guest ${seenEmail.get(k)}.` });
        seenEmail.set(k, id);
      }
      if (vip === null) { e("vip", `Guest ${id} has vip "${str(r[gm.vip])}"; use Yes or No.`); ok = false; }
      if (ok) creators.push({ row, creatorRef: id, name, email, niche: vip ? "VIP" : null, standardFee: null, maxFee: null, vip: Boolean(vip) });
    }
    if (!creators.length && !errors.some((x) => x.sheet === gName)) errors.push({ sheet: gName, row: null, field: null, message: `Sheet "${gName}" has no guests.` });
  }

  if (errors.length || !event) return { ...fail(), errors, warnings };
  if (creators.length > event.capacity)
    warnings.push({ sheet: eName, row: null, field: "venue_capacity", message: `${creators.length} guests are invited for ${event.capacity} seats. Once the venue is full, further acceptances go to the host to decide.` });

  // VIPs first, then workbook order.
  const ordered = [...creators].sort((a, b) => Number(Boolean(b.vip)) - Number(Boolean(a.vip)) || a.row - b.row);
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const invitations: InvitationRow[] = ordered.map((c) => ({
    row: c.row, inviteCode: c.creatorRef, creatorRef: c.creatorRef, campaign: event!.name, product: null,
    deliverables: `Attend ${event!.name}`, postingDeadline: today, managerEmail: event!.hostEmail,
  }));
  return {
    ok: true, kind: "EVENT", event, errors, warnings, creators: ordered, invitations,
    preview: {
      creatorCount: ordered.length, invitationCount: invitations.length, campaigns: [event.name],
      standardBudget: null, maxBudget: null, managers: [event.hostEmail.toLowerCase()], event,
      recipients: ordered.map((c) => ({ inviteCode: c.creatorRef, creatorRef: c.creatorRef, name: c.name, email: c.email, standardFee: null, maxFee: null, vip: c.vip })),
    },
  };
}
