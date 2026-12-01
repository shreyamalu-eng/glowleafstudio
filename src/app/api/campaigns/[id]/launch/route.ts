import { launchCampaign, LaunchError } from "@/lib/engine/campaigns";
import { processJobs } from "@/lib/engine/tick";
import { json, problem, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = safe(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const { id } = await ctx.params;
  try {
    const r = await launchCampaign(id);
    // Start sending immediately rather than waiting for the next cron minute.
    const jobs = await processJobs(40_000);
    return json({ ok: true, queued: r.queued, cutoff_at: r.cutoffAt, processed: jobs.processed });
  } catch (e) {
    if (e instanceof LaunchError) return problem(409, e.message);
    throw e;
  }
});
