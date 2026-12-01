import "server-only";
import { db } from "@/lib/db";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sql = any;

/** Thrown when another worker holds the invitation; the job is retried shortly without consuming an attempt. */
export class InvitationBusy extends Error {}

export type JobType = "SEND_EMAIL" | "SEND_REMINDER" | "PROCESS_INBOUND" | "CAMPAIGN_CUTOFF" | "FINALIZE_CAMPAIGN" | "INVITATION_TIMEOUT";

export interface Job {
  id: string;
  job_type: JobType;
  campaign_id: string | null;
  invitation_id: string | null;
  message_id: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export async function enqueue(sql: Sql, j: {
  type: JobType; campaignId?: string | null; invitationId?: string | null; messageId?: string | null;
  payload?: Record<string, unknown>; runAt?: Date; dedupeKey?: string; maxAttempts?: number;
}) {
  await sql`
    insert into scheduled_jobs (job_type, campaign_id, invitation_id, message_id, payload, run_at, dedupe_key, max_attempts)
    values (${j.type}, ${j.campaignId ?? null}, ${j.invitationId ?? null}, ${j.messageId ?? null},
            ${JSON.stringify(j.payload ?? {})}::text::jsonb, ${j.runAt ?? new Date()}, ${j.dedupeKey ?? null}, ${j.maxAttempts ?? 8})
    on conflict (dedupe_key) do nothing`;
}

/** Claims due jobs (and jobs whose worker died mid-run) without double-processing across concurrent ticks. */
export async function claimDueJobs(limit: number): Promise<Job[]> {
  const rows = await db()`
    update scheduled_jobs j set status = 'RUNNING', locked_until = now() + interval '3 minutes', attempts = j.attempts + 1
    where j.id in (
      select id from scheduled_jobs
      where (status = 'PENDING' and run_at <= now()) or (status = 'RUNNING' and locked_until < now())
      order by run_at
      limit ${limit}
      for update skip locked)
    returning j.*`;
  return rows as unknown as Job[];
}

export async function completeJob(id: string) {
  await db()`update scheduled_jobs set status = 'DONE', locked_until = null, last_error = null where id = ${id}`;
}

/** Re-runs later without consuming an attempt (e.g. invitation busy). */
export async function deferJob(id: string, seconds: number) {
  await db()`update scheduled_jobs set status = 'PENDING', locked_until = null, attempts = greatest(attempts - 1, 0),
    run_at = now() + make_interval(secs => ${seconds}) where id = ${id}`;
}

/** Exponential backoff: 30s, 60s, 2m, 4m ... capped at 10 minutes. Returns true if permanently failed. */
export async function failJob(job: Job, error: string, retryable: boolean): Promise<boolean> {
  const permanent = !retryable || job.attempts >= job.max_attempts;
  const delay = Math.min(30 * 2 ** Math.max(job.attempts - 1, 0), 600);
  await db()`update scheduled_jobs set status = ${permanent ? "FAILED" : "PENDING"}, locked_until = null,
    last_error = ${error.slice(0, 1000)}, run_at = now() + make_interval(secs => ${delay}) where id = ${job.id}`;
  return permanent;
}

export async function cancelInvitationJobs(sql: Sql, invitationId: string, types?: JobType[]) {
  if (types?.length)
    await sql`update scheduled_jobs set status = 'CANCELLED' where invitation_id = ${invitationId} and status = 'PENDING' and job_type = any(${types})`;
  else
    await sql`update scheduled_jobs set status = 'CANCELLED' where invitation_id = ${invitationId} and status = 'PENDING'
      and job_type in ('SEND_REMINDER','INVITATION_TIMEOUT')`;
}

export async function audit(sql: Sql, a: { campaignId?: string | null; invitationId?: string | null; action: string; details?: Record<string, unknown>; actor?: string }) {
  await sql`insert into audit_logs (campaign_id, invitation_id, actor, action, details)
    values (${a.campaignId ?? null}, ${a.invitationId ?? null}, ${a.actor ?? "system"}, ${a.action}, ${JSON.stringify(a.details ?? {})}::text::jsonb)`;
}

export async function getSettings() {
  const [s] = await db()`select * from app_settings where id = 1`;
  return s as unknown as {
    reminder_after_minutes: number; cutoff_minutes: number; max_questions_answered: number; max_inbound_turns: number;
    send_holding_reply_on_escalation: boolean; sender_display_name: string;
  };
}

/** Per-invitation lease so two workers never run the agent for the same invitation at once. */
export async function acquireLease(invitationId: string): Promise<string | null> {
  const token = crypto.randomUUID();
  const rows = await db()`update invitations set lease_until = now() + interval '2 minutes', lease_token = ${token}
    where id = ${invitationId} and (lease_until is null or lease_until < now()) returning id`;
  return rows.length ? token : null;
}

export async function releaseLease(invitationId: string, token: string) {
  await db()`update invitations set lease_until = null, lease_token = null where id = ${invitationId} and lease_token = ${token}`;
}
