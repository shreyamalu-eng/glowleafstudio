import { db } from "@/lib/db";
import { buildSummary } from "@/lib/engine/campaigns";
import { problem, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Plain-text outcome lines: "INV-001 | CONFIRMED | 12000". Live view until the summary email is sent, then the sent copy. */
export const GET = safe(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return problem(400, "Invalid campaign id.");
  const [s] = await db()`select body from campaign_summaries where campaign_id = ${id}`;
  const body = s?.body ?? buildSummary(await db()`select invite_code, status, agreed_fee from invitations where campaign_id = ${id} order by sort_order`);
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Summary-Final": s ? "true" : "false" } });
});
