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
    <Card className="p-5">
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) setFile(f); }}
        onClick={() => input.current?.click()}
        className={cn("flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed px-6 py-12 text-center transition-colors",
          drag ? "border-forest bg-forest-50" : "border-line bg-canvas hover:bg-muted/60")}>
        <FileSpreadsheet className="h-7 w-7 text-forest" strokeWidth={1.5} />
        <div className="mt-3 text-[13px] font-medium">{file ? file.name : "Drop the creator workbook here, or click to choose"}</div>
        <div className="mt-1 text-xs text-ink-faint">{file ? `${(file.size / 1024).toFixed(1)} KB` : ".xlsx or .xls with sheets “Creators” and “Invitations”"}</div>
        <input ref={input} type="file" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" className="hidden"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      {error && <div className="mt-4"><Notice tone="error">{error}</Notice></div>}
      <div className="mt-4 flex items-center justify-between">
        <p className="text-xs text-ink-faint">The workbook is validated first. Nothing is sent until you review the preview and launch.</p>
        <Button onClick={submit} disabled={!file || busy}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}Validate workbook</Button>
      </div>
    </Card>
  );
}
