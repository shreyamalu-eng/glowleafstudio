import "server-only";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { GmailApiError, GmailAuthError, getActiveAccount, gmailApi } from "@/lib/gmail/client";
import { claimDueJobs, completeJob, deferJob, failJob, audit, InvitationBusy, type Job } from "./queue";
import { onPermanentSendFailure, sendQueuedMessage } from "./outbound";
import { syncMailbox } from "./inbound";
import { AiUnavailableError, processInbound } from "./processor";
import { finalizeCampaign, handleCutoff, handleInvitationTimeout, handleReminder } from "./campaigns";

/* eslint-disable @typescript-eslint/no-explicit-any */

async function runJob(job: Job): Promise<void> {
  switch (job.job_type) {
    case "SEND_EMAIL": await sendQueuedMessage(job.message_id!); return;
    case "SEND_REMINDER": await handleReminder(job.invitation_id!); return;
    case "PROCESS_INBOUND": await processInbound(job.message_id!); return;
    case "CAMPAIGN_CUTOFF": {
      const r = await handleCutoff(job.campaign_id!, job.attempts);
      if (r === "deferred") throw new InvitationBusy("replies still processing");
      return;
    }
    case "FINALIZE_CAMPAIGN": await finalizeCampaign(job.campaign_id!); return;
    case "INVITATION_TIMEOUT": await handleInvitationTimeout(job.invitation_id!); return;
  }
}

async function onPermanentFailure(job: Job, error: string) {
  if (job.job_type === "SEND_EMAIL" && job.message_id) await onPermanentSendFailure(job.message_id, error);
  if (job.job_type === "PROCESS_INBOUND" && job.message_id) {
    // AI could not interpret after retries: never guess — escalate to the manager.
    await processInbound(job.message_id, { forceEscalateReason: `The reply could not be interpreted automatically (${error.slice(0, 200)}).` }).catch(() => {});
  }
  await audit(db(), { campaignId: job.campaign_id, invitationId: job.invitation_id, action: "job.failed_permanently", details: { type: job.job_type, error } });
}

export async function processJobs(budgetMs = 40_000): Promise<{ processed: number; failed: number; deferred: number }> {
  const start = Date.now();
  const stats = { processed: 0, failed: 0, deferred: 0 };
  while (Date.now() - start < budgetMs) {
    const jobs = await claimDueJobs(10);
    if (!jobs.length) break;
    // Different invitations run in parallel; the per-invitation lease serialises work on the same one.
    await Promise.all(jobs.map(async (job) => {
      try {
        await runJob(job);
        await completeJob(job.id);
        stats.processed++;
      } catch (e) {
        const err = e as Error;
        if (e instanceof InvitationBusy) { await deferJob(job.id, 15); stats.deferred++; return; }
        const retryable = e instanceof GmailAuthError || e instanceof AiUnavailableError || (e instanceof GmailApiError ? e.retryable : true);
        const permanent = await failJob(job, err.message, retryable);
        stats.failed++;
        if (permanent) await onPermanentFailure(job, err.message);
      }
    }));
  }
  return stats;
}

/** Recovery sweep: re-derives work from durable state, so missed jobs/notifications or restarts can't strand a campaign. */
async function sweep() {
  const sql = db();
  const overdue = await sql`select id from campaigns where status = 'ACTIVE' and cutoff_at < now() - interval '2 minutes'`;
  for (const c of overdue) await handleCutoff(c.id, 5).catch(() => {});
  const finalizing = await sql`select c.id from campaigns c where c.status in ('ACTIVE','FINALIZING')
    and not exists (select 1 from campaign_summaries s where s.campaign_id = c.id)`;
  for (const c of finalizing) await finalizeCampaign(c.id).catch(() => {});
  // Inbound messages that were stored but never got a job (e.g. crash between insert and enqueue).
  await sql`insert into scheduled_jobs (job_type, campaign_id, invitation_id, message_id, dedupe_key, max_attempts)
    select 'PROCESS_INBOUND', m.campaign_id, m.invitation_id, m.id, 'inbound:' || m.id, 5 from email_messages m
    where m.direction = 'INBOUND' and m.status = 'RECEIVED' and m.invitation_id is not null and m.created_at < now() - interval '2 minutes'
    on conflict (dedupe_key) do nothing`;
  // Outbound messages left QUEUED without a live job.
  await sql`insert into scheduled_jobs (job_type, campaign_id, invitation_id, message_id, dedupe_key, max_attempts)
    select 'SEND_EMAIL', m.campaign_id, m.invitation_id, m.id, 'send:' || m.id, 20 from email_messages m
    where m.direction = 'OUTBOUND' and m.status in ('QUEUED','SENDING') and m.created_at < now() - interval '5 minutes'
    on conflict (dedupe_key) do nothing`;
}

export async function renewWatchIfNeeded(force = false) {
  const topic = env.pubsubTopic();
  const acct = await getActiveAccount();
  if (!topic || !acct || acct.status !== "CONNECTED") return null;
  if (!force && acct.watch_expiration && new Date(acct.watch_expiration).getTime() - Date.now() > 24 * 3600_000) return "valid";
  try {
    const w = await gmailApi.watch(acct, topic);
    await db()`update email_accounts set watch_expiration = ${new Date(Number(w.expiration))}, watch_status = 'ACTIVE',
      history_id = coalesce(history_id, ${w.historyId}) where id = ${acct.id}`;
    return "renewed";
  } catch (e) {
    await db()`update email_accounts set watch_status = ${`ERROR: ${(e as Error).message.slice(0, 300)}`} where id = ${acct.id}`;
    return "error";
  }
}

let lastScan = 0;
/** One engine pass: pull new mail (History API + periodic inbox scan), run due jobs, recover stranded work, renew the watch. */
export async function tick(source: string) {
  const started = Date.now();
  const scan = Date.now() - lastScan > 5 * 60_000;
  if (scan) lastScan = Date.now();
  const sync = await syncMailbox({ scan }).catch((e) => ({ error: (e as Error).message }));
  const jobs = await processJobs(35_000);
  await sweep().catch(() => {});
  const jobs2 = Date.now() - started < 45_000 ? await processJobs(8_000) : { processed: 0, failed: 0, deferred: 0 };
  const watch = await renewWatchIfNeeded().catch(() => "error");
  return { source, sync, jobs: { processed: jobs.processed + jobs2.processed, failed: jobs.failed + jobs2.failed, deferred: jobs.deferred + jobs2.deferred }, watch, ms: Date.now() - started };
}

export const _test = { runJob };
