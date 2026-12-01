import { z } from "zod";
import { decideEscalation, LaunchError } from "@/lib/engine/campaigns";
import { processJobs } from "@/lib/engine/tick";
import { json, problem, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({
  decision: z.enum(["APPROVE_TERMS", "REJECT_TERMS_CONTINUE", "CLOSE_DECLINED", "HANDLED_OFFLINE"]),
  notes: z.string().max(1000).default(""),
});

export const POST = safe(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const { id } = await ctx.params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return problem(400, "Invalid decision.");
  try {
    await decideEscalation(id, parsed.data.decision, parsed.data.notes.trim());
    await processJobs(20_000);
    return json({ ok: true });
  } catch (e) {
    if (e instanceof LaunchError) return problem(409, e.message);
    throw e;
  }
});
