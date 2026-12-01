import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/engine/queue";
import { json, problem, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
const Body = z.object({
  reminder_after_minutes: z.number().int().min(1).max(1440),
  cutoff_minutes: z.number().int().min(5).max(10080),
  max_questions_answered: z.number().int().min(0).max(5),
  max_inbound_turns: z.number().int().min(2).max(30),
  send_holding_reply_on_escalation: z.boolean(),
  sender_display_name: z.string().trim().min(1).max(80),
});

export const POST = safe(async (req: Request) => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return problem(400, p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const s = p.data;
  if (s.reminder_after_minutes >= s.cutoff_minutes) return problem(400, "The reminder must be scheduled before the cutoff.");
  await db()`update app_settings set reminder_after_minutes = ${s.reminder_after_minutes}, cutoff_minutes = ${s.cutoff_minutes},
    max_questions_answered = ${s.max_questions_answered}, max_inbound_turns = ${s.max_inbound_turns},
    send_holding_reply_on_escalation = ${s.send_holding_reply_on_escalation}, sender_display_name = ${s.sender_display_name}, updated_at = now() where id = 1`;
  await audit(db(), { action: "settings.updated", actor: "manager", details: s });
  return json({ ok: true });
});
