import { db } from "@/lib/db";
import { json, problem, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f-]{36}$/i;

export const GET = safe(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return problem(400, "Invalid campaign id.");
  const [c] = await db()`select * from campaigns where id = ${id}`;
  if (!c) return problem(404, "Campaign not found.");
  const invitations = await db()`select i.invite_code, i.status, i.agreed_fee, i.current_offer, i.standard_fee, i.max_fee, i.outcome_reason,
      cr.creator_ref, cr.name as creator_name, cr.email as creator_email, i.manager_email, i.reply_token, i.thread_id
    from invitations i join creators cr on cr.id = i.creator_id where i.campaign_id = ${id} order by i.sort_order`;
  const [summary] = await db()`select s.body, s.recipients, m.status as email_status, m.sent_at from campaign_summaries s
    left join email_messages m on m.id = s.email_message_id where s.campaign_id = ${id}`;
  return json({ ok: true, campaign: c, invitations, summary: summary ?? null });
});
