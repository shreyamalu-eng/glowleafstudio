"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { Button, Notice } from "@/components/ui";

export function LaunchButton({ campaignId, count }: { campaignId: string; count: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function launch() {
    setBusy(true); setError(null);
    const res = await fetch(`/api/campaigns/${campaignId}/launch`, { method: "POST" }).catch(() => null);
    const data = await res?.json().catch(() => ({}));
    setBusy(false); setConfirm(false);
    if (!res?.ok) setError(data?.error ?? "Launch failed.");
    router.refresh();
  }
  return (
    <div className="flex flex-col items-end gap-2">
      {confirm ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-ink-soft">Send {count} invitation{count === 1 ? "" : "s"} now?</span>
          <Button variant="secondary" size="sm" onClick={() => setConfirm(false)} disabled={busy}>Cancel</Button>
          <Button size="sm" onClick={launch} disabled={busy}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}Confirm launch</Button>
        </div>
      ) : <Button onClick={() => setConfirm(true)}><Send className="h-3.5 w-3.5" />Launch campaign</Button>}
      {error && <div className="max-w-md"><Notice tone="error">{error}</Notice></div>}
    </div>
  );
}

export function SyncButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button variant="secondary" size="sm" disabled={busy} onClick={async () => {
      setBusy(true); await fetch("/api/sync", { method: "POST" }).catch(() => null); setBusy(false); router.refresh();
    }}>
      <RefreshCw className={busy ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />Check inbox now
    </Button>
  );
}
