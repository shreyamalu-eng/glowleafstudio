import { db } from "@/lib/db";
import { verifyWebhook } from "@/lib/email/resend";
import { handleDeliveryEvent, ingestReceived } from "@/lib/engine/inbound";
import { processJobs } from "@/lib/engine/tick";
import { json, problem } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Resend webhook (Svix-signed). email.received → fetch full email via API, store once, run the agent immediately.
 * Delivery events update the outbound message. Duplicates are harmless (unique provider id); missed events are
 * recovered by the per-minute poll in /api/cron/tick.
 */
export async function POST(req: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return problem(503, "RESEND_WEBHOOK_SECRET is not configured");
  const raw = await req.text();
  const ok = verifyWebhook(raw, { id: req.headers.get("svix-id"), timestamp: req.headers.get("svix-timestamp"), signature: req.headers.get("svix-signature") }, secret);
  if (!ok) return problem(401, "Invalid webhook signature");
  let event: { type?: string; data?: { email_id?: string; bounce?: { message?: string }; failed?: { reason?: string } } };
  try { event = JSON.parse(raw); } catch { return problem(400, "Invalid JSON"); }
  const id = event.data?.email_id;
  try {
    await db()`update mail_state set last_webhook_at = now(), webhook_events = webhook_events + 1 where id = 1`;
    if (event.type === "email.received" && id) {
      await ingestReceived(id);
      await processJobs(40_000); // answer the creator now rather than at the next cron minute
    } else if (id && ["email.delivered", "email.bounced", "email.failed", "email.complained", "email.delivery_delayed"].includes(event.type ?? "")) {
      await handleDeliveryEvent(event.type!, id, event.data?.bounce?.message ?? event.data?.failed?.reason ?? null);
    }
    return json({ ok: true });
  } catch (e) {
    // 500 makes Resend retry; ingestion is idempotent so retries are safe.
    return problem(500, (e as Error).message);
  }
}
