import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { tick } from "@/lib/engine/tick";
import { json, problem, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const authorised = (req: Request) => {
  const secret = env.cronSecret();
  if (!secret) return false;
  const h = req.headers.get("authorization") ?? "";
  return safeEqual(h, `Bearer ${secret}`);
};

/** Called every minute by Supabase Cron (pg_cron + pg_net). Also accepts Vercel Cron's GET. */
const handler = safe(async (req: Request) => {
  if (!authorised(req)) return problem(401, "Unauthorised");
  const dbErr = requireDb(); if (dbErr) return dbErr;
  return json({ ok: true, ...(await tick(req.method === "GET" ? "vercel-cron" : "supabase-cron")) });
});
export const GET = handler;
export const POST = handler;
