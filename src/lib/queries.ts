import "server-only";
import { db, dbConfigured } from "@/lib/db";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Runs a read query; returns fallback (and never throws) so pages render even before setup. */
export async function safeQuery<T>(fn: () => Promise<T>, fallback: T): Promise<{ data: T; error: string | null }> {
  if (!dbConfigured()) return { data: fallback, error: "DATABASE_URL is not configured." };
  try {
    return { data: await fn(), error: null };
  } catch (e) {
    const msg = (e as Error).message ?? "";
    console.error("query failed", msg);
    // Show a safe summary only: raw driver errors can include parts of the connection string.
    return { data: fallback, error: /ENOTFOUND|Invalid URL|invalid port|password|ECONNREFUSED|ETIMEDOUT|timeout|connect/i.test(msg)
      ? "The database connection failed. Check DATABASE_URL in the deployment settings."
      : "A database query failed. See the server logs for details." };
  }
}

export const sql = () => db() as any;

export async function openEscalationCount() {
  const r = await safeQuery(async () => (await sql()`select count(*)::int as n from escalations where status = 'OPEN'`)[0].n as number, 0);
  return r.data;
}

export const ACTION_LABELS: Record<string, string> = {
  "campaign.created": "Workbook validated and campaign created",
  "campaign.validation_failed": "Workbook failed validation — nothing sent",
  "campaign.launched": "Campaign launched",
  "campaign.cutoff": "Two-hour cutoff reached",
  "campaign.summary_queued": "Summary email queued",
  "email.accepted": "Email accepted by mail server",
  "email.delivered": "Email delivered",
  "email.bounced": "Email bounced",
  "email.failed": "Email delivery failed",
  "email.received": "Reply received",
  "email.send_failed": "Email send failed",
  "email.cancelled": "Scheduled email cancelled",
  "email.duplicate_ignored": "Duplicate reply ignored",
  "email.late_reply": "Late reply recorded",
  "agent.decision": "Agent decision",
  "invitation.escalated": "Escalated to manager",
  "escalation.decided": "Manager decision recorded",
  "creator.opted_out": "Creator opted out",
  "reminder.queued": "Reminder queued",
  "reminder.skipped": "Reminder skipped",
  "settings.updated": "Settings updated",
  "job.failed_permanently": "Background job failed",
};
