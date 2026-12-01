import { formatSummaryFee } from "@/lib/negotiation/compose";
// Mirrors buildSummary() in src/lib/engine/campaigns.ts (that module needs a DB); integration tests check the real one.
export const buildSummary = (rows: { invite_code: string; status: string; agreed_fee: number | null }[]) =>
  rows.map((r) => `${r.invite_code} | ${r.status} | ${r.status === "CONFIRMED" && r.agreed_fee !== null ? formatSummaryFee(Number(r.agreed_fee)) : "-"}`).join("\n");
