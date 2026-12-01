import "server-only";
import { env } from "@/lib/env";

export const WORKBOOK_BUCKET = "workbooks";

/** Stores the original upload in a private Supabase Storage bucket (service role only). */
export async function storeWorkbook(buf: Buffer, filename: string, digest: string): Promise<string | null> {
  const url = env.supabaseUrl();
  const key = env.supabaseServiceKey();
  if (!url || !key) return null;
  const safe = filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80);
  const path = `${new Date().toISOString().slice(0, 10)}/${digest.slice(0, 16)}-${safe}`;
  const res = await fetch(`${url}/storage/v1/object/${WORKBOOK_BUCKET}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, apikey: key, "Content-Type": "application/octet-stream", "x-upsert": "true" },
    body: new Uint8Array(buf),
  });
  if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
  return `${WORKBOOK_BUCKET}/${path}`;
}
