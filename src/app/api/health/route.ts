import { db, dbConfigured } from "@/lib/db";
import { env } from "@/lib/env";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let database = "not_configured";
  if (dbConfigured()) {
    try { await db()`select 1`; database = "ok"; } catch (e) { database = `error: ${(e as Error).message}`; }
  }
  return json({
    ok: database === "ok", database,
    email: env.resendKey() && env.emailFrom() ? `resend (${env.emailFrom()})` : "missing RESEND_API_KEY / EMAIL_FROM",
    webhook: env.resendWebhookSecret() ? "configured" : "missing RESEND_WEBHOOK_SECRET (polling only)",
    ai: env.geminiKey() ? `gemini (${env.geminiModel()})` : "missing GEMINI_API_KEY",
    cron: env.cronSecret() ? "configured" : "missing CRON_SECRET",
  });
}
