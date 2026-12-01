import { createCampaignFromWorkbook, launchCampaign, LaunchError } from "@/lib/engine/campaigns";
import { db } from "@/lib/db";
import { json, problem, requireDb, safe } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Upload a workbook (multipart field "file", .xlsx or .xls).
 * Validates before anything is sent. Add field/query launch=true to launch immediately when valid (for automated runs).
 */
export const POST = safe(async (req: Request) => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const ct = req.headers.get("content-type") ?? "";
  let buf: Buffer | null = null;
  let filename = "upload.xlsx";
  let launch = new URL(req.url).searchParams.get("launch") === "true";
  if (ct.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return problem(400, "Could not read the upload. Send multipart/form-data with a \"file\" field.");
    const file = (form.get("file") ?? form.get("workbook")) as File | null;
    if (!file || typeof file === "string") return problem(400, "No file uploaded. Attach the Excel workbook in a field named \"file\".");
    filename = file.name || filename;
    if (file.size > MAX_BYTES) return problem(413, "The file is larger than 5 MB.");
    buf = Buffer.from(await file.arrayBuffer());
    if (String(form.get("launch") ?? "") === "true") launch = true;
  } else if (ct.includes("spreadsheet") || ct.includes("excel") || ct.includes("octet-stream")) {
    buf = Buffer.from(await req.arrayBuffer());
    filename = req.headers.get("x-filename") ?? filename;
  } else {
    return problem(415, "Upload the workbook as multipart/form-data (field \"file\") or as a raw .xlsx body.");
  }
  if (!buf.length) return problem(400, "The uploaded file is empty.");
  if (!/\.(xlsx|xls)$/i.test(filename)) return problem(400, `"${filename}" is not an Excel workbook. Upload a .xlsx or .xls file.`);

  const r = await createCampaignFromWorkbook(buf, filename);
  const body: Record<string, unknown> = {
    ok: r.ok, campaign_id: r.campaignId, status: r.ok ? "READY" : "VALIDATION_FAILED",
    errors: r.validation.errors, warnings: r.validation.warnings, preview: r.validation.preview, do_not_contact: r.doNotContact,
    message: r.ok ? "Workbook is valid. Review the preview and launch the campaign." : "Workbook failed validation. No emails were sent. Fix the listed rows and upload again.",
  };
  if (!r.ok) return json(body, 422);
  if (launch) {
    try {
      const l = await launchCampaign(r.campaignId!, "api");
      body.status = "ACTIVE"; body.launched = true; body.queued_invitations = l.queued; body.cutoff_at = l.cutoffAt;
    } catch (e) {
      if (e instanceof LaunchError) { body.launched = false; body.launch_error = e.message; return json(body, 409); }
      throw e;
    }
  }
  return json(body, 201);
});

export const GET = safe(async () => {
  const dbErr = requireDb(); if (dbErr) return dbErr;
  const rows = await db()`select c.id, c.name, c.status, c.created_at, c.launched_at, c.cutoff_at, c.completed_at,
      count(i.id)::int as invitations,
      count(*) filter (where i.status = 'CONFIRMED')::int as confirmed
    from campaigns c left join invitations i on i.campaign_id = c.id group by c.id order by c.created_at desc limit 100`;
  return json({ ok: true, campaigns: rows });
});
