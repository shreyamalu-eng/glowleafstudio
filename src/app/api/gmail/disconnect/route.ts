import { db } from "@/lib/db";
import { safeEqual } from "@/lib/crypto";
import { json, problem, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
export const POST = safe(async (req: Request) => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const passcode = process.env.ADMIN_PASSCODE;
  const body = (await req.json().catch(() => ({}))) as { passcode?: string };
  if (passcode && !safeEqual(body.passcode ?? "", passcode)) return problem(403, "Admin passcode required.");
  await db()`update email_accounts set status = 'DISCONNECTED', access_token_enc = null where provider = 'gmail'`;
  return json({ ok: true });
});
