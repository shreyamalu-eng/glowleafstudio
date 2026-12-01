import * as XLSX from "xlsx";

export type Rows = (string | number | null | Date)[][];
export const CREATORS_HEADER = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"];
export const INVITES_HEADER = ["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"];

export function makeWorkbook(sheets: Record<string, Rows>, bookType: XLSX.BookType = "xlsx"): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(wb, { type: "buffer", bookType }) as Buffer;
}

export function templateWorkbook(over: { creators?: Rows; invites?: Rows } = {}) {
  return makeWorkbook({
    Creators: [CREATORS_HEADER, ...(over.creators ?? [
      ["C001", "Riya Kapoor", "riya.kapoor@example.com", "Skincare", 10000, 14000],
      ["C002", "Arjun Mehta", "arjun.m@example.org", "Lifestyle", 8000, 12000],
    ])],
    Invitations: [INVITES_HEADER, ...(over.invites ?? [
      ["INV-001", "C001", "Glow Serum Launch", "1 Reel and 2 Stories", "2026-12-15", "manager@example.com"],
      ["INV-002", "C002", "Glow Serum Launch", "1 Reel", "2026-12-20", "manager@example.com"],
    ])],
  });
}
