import { createRemoteJWKSet, jwtVerify } from "jose";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { tick } from "@/lib/engine/tick";
import { json, problem } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const googleJwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

/** Verifies the push came from Google Pub/Sub: OIDC JWT (preferred) and/or a shared verification token. */
async function verify(req: Request): Promise<boolean> {
  const token = env.pubsubVerificationToken();
  const audience = env.pubsubAudience();
  if (!token && !audience) return false; // refuse unauthenticated webhooks
  if (token && !safeEqual(new URL(req.url).searchParams.get("token") ?? "", token)) return false;
  if (audience) {
    const auth = req.headers.get("authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return false;
    try {
      const { payload } = await jwtVerify(auth.slice(7), googleJwks, { audience, issuer: ["https://accounts.google.com", "accounts.google.com"] });
      if (process.env.PUBSUB_SERVICE_ACCOUNT && payload.email !== process.env.PUBSUB_SERVICE_ACCOUNT) return false;
    } catch { return false; }
  }
  return true;
}

export async function POST(req: Request) {
  if (!(await verify(req))) return problem(401, "Unverified push");
  try {
    const body = (await req.json().catch(() => null)) as { message?: { data?: string } } | null;
    const data = body?.message?.data ? JSON.parse(Buffer.from(body.message.data, "base64").toString("utf8")) : null;
    await db()`update email_accounts set last_push_at = now() where lower(email) = lower(${data?.emailAddress ?? ""})`;
    // The notification only says "something changed"; History API sync does the real work (idempotent, so duplicates are harmless).
    const r = await tick("pubsub");
    return json({ ok: true, ...r });
  } catch (e) {
    // 200 so Pub/Sub doesn't hot-loop; the per-minute cron poll will recover anything missed.
    return json({ ok: false, error: (e as Error).message });
  }
}
