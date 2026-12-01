"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Notice } from "@/components/ui";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function SettingsForm({ initial }: { initial: any }) {
  const router = useRouter();
  const [s, setS] = useState({ ...initial });
  const [msg, setMsg] = useState<{ tone: "good" | "error"; text: string } | null>(null);
  const set = (k: string, v: unknown) => setS((p: any) => ({ ...p, [k]: v }));
  async function save() {
    const res = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      reminder_after_minutes: Number(s.reminder_after_minutes), cutoff_minutes: Number(s.cutoff_minutes),
      max_questions_answered: Number(s.max_questions_answered), max_inbound_turns: Number(s.max_inbound_turns),
      send_holding_reply_on_escalation: Boolean(s.send_holding_reply_on_escalation), sender_display_name: s.sender_display_name }) }).catch(() => null);
    const d = await res?.json().catch(() => ({}));
    setMsg(res?.ok ? { tone: "good", text: "Saved. Applies to campaigns created from now on." } : { tone: "error", text: d?.error ?? "Could not save." });
    router.refresh();
  }
  const field = "h-8 w-full rounded-md border border-line bg-surface px-2.5 text-[13px] focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/20";
  return (
    <div className="space-y-3 px-4 py-3 text-[13px]">
      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1"><span className="text-xs text-ink-soft">Reminder after (minutes)</span><input className={field} type="number" min={1} value={s.reminder_after_minutes} onChange={(e) => set("reminder_after_minutes", e.target.value)} /></label>
        <label className="space-y-1"><span className="text-xs text-ink-soft">Cutoff after launch (minutes)</span><input className={field} type="number" min={5} value={s.cutoff_minutes} onChange={(e) => set("cutoff_minutes", e.target.value)} /></label>
        <label className="space-y-1"><span className="text-xs text-ink-soft">Brief questions answered</span><input className={field} type="number" min={0} max={5} value={s.max_questions_answered} onChange={(e) => set("max_questions_answered", e.target.value)} /></label>
        <label className="space-y-1"><span className="text-xs text-ink-soft">Max creator replies before escalation</span><input className={field} type="number" min={2} max={30} value={s.max_inbound_turns} onChange={(e) => set("max_inbound_turns", e.target.value)} /></label>
      </div>
      <label className="block space-y-1"><span className="text-xs text-ink-soft">Sender display name</span><input className={field} value={s.sender_display_name} onChange={(e) => set("sender_display_name", e.target.value)} /></label>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-[#1F4D3A]" checked={s.send_holding_reply_on_escalation} onChange={(e) => set("send_holding_reply_on_escalation", e.target.checked)} />
        Send the creator a neutral “passed to our manager” note when escalating</label>
      <div className="rounded-md bg-muted/60 px-3 py-2 text-xs text-ink-soft">
        Fixed rules (not configurable): opening offer = standard fee · at most one counteroffer, at exactly the approved maximum · never above the maximum · one clarification, then declined · one reminder · opt-outs are permanent.
      </div>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <div className="flex justify-end"><Button onClick={save}>Save settings</Button></div>
    </div>
  );
}
