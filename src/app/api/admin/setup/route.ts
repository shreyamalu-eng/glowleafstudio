import fs from "fs";
import path from "path";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { json, problem, requireDb } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One-click database setup, protected by CRON_SECRET (Authorization: Bearer <CRON_SECRET>).
 * Applies supabase/migrations/*.sql once each (tracked in _glowleaf_migrations), stores the app URL and cron secret
 * in Supabase Vault for the every-minute scheduler, and reports what exists. Idempotent: safe to call again.
 */
export async function POST(req: Request) {
  const secret = env.cronSecret();
  if (!secret || !safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return problem(401, "Unauthorised");
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const sql = db();
  const report: Record<string, unknown> = {};
  try {
    await sql`create table if not exists _glowleaf_migrations (name text primary key, applied_at timestamptz not null default now())`;
    const dir = path.join(process.cwd(), "supabase/migrations");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const applied: string[] = [];
    const skipped: string[] = [];
    const force = new URL(req.url).searchParams.get("force") === "true";
    for (const f of files) {
      const [done] = await sql`select 1 from _glowleaf_migrations where name = ${f}`;
      if (done && !force) { skipped.push(f); continue; }
      try {
        await sql.unsafe(fs.readFileSync(path.join(dir, f), "utf8"));
        await sql`insert into _glowleaf_migrations (name) values (${f}) on conflict (name) do update set applied_at = now()`;
        applied.push(f);
      } catch (e) {
        report.applied = applied;
        return json({ ok: false, failed_migration: f, error: (e as Error).message.slice(0, 500), ...report }, 500);
      }
    }
    report.applied = applied;
    report.already_applied = skipped;

    // Vault secrets for the pg_cron → /api/cron/tick schedule.
    const [vault] = await sql`select exists(select 1 from pg_namespace where nspname = 'vault') as ok`;
    if (vault.ok) {
      for (const [name, value] of [["app_url", env.appUrl()], ["cron_secret", secret]] as const) {
        const [row] = await sql`select id from vault.secrets where name = ${name}`;
        if (row) await sql`select vault.update_secret(${row.id}::uuid, ${value})`;
        else await sql`select vault.create_secret(${value}, ${name})`;
      }
      report.vault = "app_url and cron_secret stored";
    } else report.vault = "vault schema not available";

    const ext = await sql`select name, installed_version from pg_available_extensions where name in ('pg_cron','pg_net')`;
    report.extensions = Object.fromEntries(ext.map((e: any) => [e.name, e.installed_version ?? "available, not installed"])); // eslint-disable-line @typescript-eslint/no-explicit-any
    const [cron] = await sql`select exists(select 1 from pg_namespace where nspname = 'cron') as ok`;
    report.cron_job = cron.ok ? ((await sql`select schedule, active from cron.job where jobname = 'glowleaf-engine-tick'`)[0] ?? "missing") : "pg_cron not installed";
    report.tables = (await sql`select tablename from pg_tables where schemaname = 'public' order by 1`).map((r: any) => r.tablename); // eslint-disable-line @typescript-eslint/no-explicit-any
    return json({ ok: true, ...report });
  } catch (e) {
    return json({ ok: false, error: (e as Error).message.slice(0, 500), ...report }, 500);
  }
}
