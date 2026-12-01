import { db, dbConfigured } from "@/lib/db";
import { env } from "@/lib/env";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let database = "not_configured";
  let gmail = "not_connected";
  if (dbConfigured()) {
    try {
      await db()`select 1`;
      database = "ok";
      const [a] = await db()`select status from email_accounts where provider = 'gmail' and status <> 'DISCONNECTED' order by updated_at desc limit 1`;
      gmail = a?.status ?? "not_connected";
    } catch (e) { database = `error: ${(e as Error).message}`; }
  }
  return json({ ok: database === "ok", database, gmail, anthropic: env.anthropicKey() ? "configured" : "missing",
    pubsub: env.pubsubTopic() ? "configured" : "polling_only", cron: env.cronSecret() ? "configured" : "missing" });
}
