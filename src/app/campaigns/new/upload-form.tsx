"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { Button, Card, Notice } from "@/components/ui";
import { cn } from "@/lib/utils";

export function UploadForm() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/campaigns", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (data.campaign_id) router.push(`/campaigns/${data.campaign_id}`);
      else setError(data.error ?? `Upload failed (${res.status}).`);
    } catch {
      setError("Network error while uploading. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-3">
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) setFile(f); }}
        onClick={() => input.current?.click()}
        className={cn("relative flex cursor-pointer flex-col items-center justify-center overflow-hidden rounded-3xl border-2 border-dashed px-6 py-16 text-center transition-colors",
          drag ? "border-glow bg-glow-50" : "border-line bg-muted hover:border-glow-200 hover:bg-glow-50")}>
        <div className="glow-blob left-1/2 top-1/2 h-48 w-48 -translate-x-1/2 -translate-y-1/2 opacity-30" />
        <span className="relative flex h-16 w-16 items-center justify-center rounded-3xl bg-night text-white shadow-night"><FileSpreadsheet className="h-7 w-7" strokeWidth={1.6} /></span>
        <div className="relative mt-5 font-display text-2xl">{file ? file.name : "Drop the creator workbook here, or click to choose"}</div>
        <div className="relative mt-1 text-xs text-ink-faint">{file ? `${(file.size / 1024).toFixed(1)} KB` : ".xlsx or .xls with sheets “Creators” and “Invitations”"}</div>
        <input ref={input} type="file" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" className="hidden"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      {error && <div className="mt-4"><Notice tone="error">{error}</Notice></div>}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 px-3 pb-2">
        <p className="text-xs text-ink-faint">The workbook is validated first. Nothing is sent until you review the preview and launch.</p>
        <Button size="lg" onClick={submit} disabled={!file || busy}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}Validate workbook</Button>
      </div>
    </Card>
  );
}
