import { tick } from "@/lib/engine/tick";
import { json, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

let last = 0;
/** "Sync now" button. Rate limited; the scheduled cron does the same work every minute regardless. */
export const POST = safe(async () => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  if (Date.now() - last < 10_000) return json({ ok: true, skipped: "rate-limited" });
  last = Date.now();
  return json({ ok: true, ...(await tick("manual")) });
});
