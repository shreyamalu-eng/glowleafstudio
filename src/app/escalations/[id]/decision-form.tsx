"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { cn } from "@/lib/utils";

const OPTIONS = [
  { value: "APPROVE_TERMS", label: "Approve the request", help: "Email the creator that the request is approved and ask them to confirm the fee." },
  { value: "REJECT_TERMS_CONTINUE", label: "Decline the request, keep the offer", help: "Tell the creator we can't accommodate it; the original brief and fee stand." },
  { value: "CLOSE_DECLINED", label: "Close the invitation", help: "Mark DECLINED and send a polite closing note." },
  { value: "HANDLED_OFFLINE", label: "I'll handle it myself", help: "Record the decision; no email is sent and the status stays ESCALATED." },
];

export function DecisionForm({ escalationId }: { escalationId: string }) {
  const router = useRouter();
  const [decision, setDecision] = useState("APPROVE_TERMS");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true); setError(null);
    const res = await fetch(`/api/escalations/${escalationId}/decision`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, notes }) }).catch(() => null);
    const data = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok) setError(data?.error ?? "Could not save the decision.");
    router.refresh();
  }
  return (
    <div className="space-y-3 px-4 py-3">
      <div className="space-y-2">
        {OPTIONS.map((o) => (
          <label key={o.value} className={cn("flex cursor-pointer gap-2.5 rounded-md border px-3 py-2", decision === o.value ? "border-forest bg-forest-50" : "border-line hover:bg-muted/50")}>
            <input type="radio" name="decision" value={o.value} checked={decision === o.value} onChange={() => setDecision(o.value)} className="mt-0.5 accent-[#1F4D3A]" />
            <span><span className="block text-[13px] font-medium">{o.label}</span><span className="block text-xs text-ink-faint">{o.help}</span></span>
          </label>
        ))}
      </div>
      <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={1000}
        placeholder={decision === "APPROVE_TERMS" ? "What is approved (included in the email to the creator), e.g. “3-month Instagram ad usage at the agreed fee”" : "Notes (optional)"}
        className="w-full rounded-md border border-line bg-surface px-3 py-2 text-[13px] focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/20" />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex justify-end"><Button onClick={submit} disabled={busy}>{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Record decision</Button></div>
    </div>
  );
}
