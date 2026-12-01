import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { json, problem } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Diagnostics for DATABASE_URL without revealing the password. Requires Authorization: Bearer <CRON_SECRET>. */
export async function GET(req: Request) {
  const secret = env.cronSecret();
  if (!secret || !safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return problem(401, "Unauthorised");
  const raw = process.env.DATABASE_URL ?? "";
  if (!raw) return json({ ok: false, configured: false });
  const at = raw.lastIndexOf("@");
  const scheme = raw.match(/^([a-z]+):\/\//)?.[1] ?? null;
  const creds = at > 0 ? raw.slice(raw.indexOf("://") + 3, at) : "";
  const colon = creds.indexOf(":");
  const user = colon >= 0 ? creds.slice(0, colon) : creds;
  const pass = colon >= 0 ? creds.slice(colon + 1) : "";
  const hostPart = at > 0 ? raw.slice(at + 1) : "";
  const m = hostPart.match(/^([^:/?#]+)(?::(\d+))?\/?([^?#]*)/);
  return json({
    ok: true, scheme, user,
    host: m?.[1] ?? null, port: m?.[2] ?? null, database: m?.[3] || null,
    password: { length: pass.length, has_placeholder: /\[|\]|YOUR-PASSWORD/i.test(pass), has_unencoded_symbols: /[@/#?:\s"]/.test(pass) },
    wrapped_in_quotes: /^["']|["']$/.test(raw.trim()),
    looks_like_transaction_pooler: /pooler\.supabase\.com$/.test(m?.[1] ?? "") && m?.[2] === "6543",
  });
}
