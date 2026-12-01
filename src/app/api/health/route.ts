import { db, dbConfigured } from "@/lib/db";
import { env } from "@/lib/env";
import { mailConfigured } from "@/lib/email/mailbox";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let database = "not_configured";
  if (dbConfigured()) {
    try { await db()`select 1`; database = "ok"; } catch (e) {
      // Never echo driver errors publicly: they can contain parts of the connection string.
      const msg = (e as Error).message ?? "";
      console.error("health: database check failed", msg);
      database = /ENOTFOUND|Invalid URL|invalid port/i.test(msg) ? "error: DATABASE_URL is malformed (check the password has no unencoded symbols)"
        : /password authentication/i.test(msg) ? "error: database password rejected"
        : /timeout|ECONNREFUSED|ETIMEDOUT/i.test(msg) ? "error: database unreachable"
        : "error: database connection failed";
    }
  }
  return json({
    ok: database === "ok", database,
    mailbox: mailConfigured() ? `configured (${env.mailUser()})` : "missing MAIL_USER / MAIL_PASSWORD",
    ai: env.geminiKey() ? `gemini (${env.geminiModel()})` : "missing GEMINI_API_KEY",
    cron: env.cronSecret() ? "configured" : "missing CRON_SECRET",
  });
}
