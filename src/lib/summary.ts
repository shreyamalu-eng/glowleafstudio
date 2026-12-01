/* eslint-disable @typescript-eslint/no-explicit-any */
/** Same format as the summary email; used for the live preview. */
export function buildSummaryClient(invs: any[]): string {
  return invs.map((i) => `${i.invite_code} | ${["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"].includes(i.status) ? i.status : `${i.status} (in progress)`} | ${i.status === "CONFIRMED" ? String(Number(i.agreed_fee)) : "-"}`).join("\n");
}
