// LIVE acceptance test against a deployed instance. Uses real Gmail: nothing is simulated.
//   node scripts/live-test.mjs https://your-app.vercel.app path/to/workbook.xlsx [--launch]
// 1. uploads the workbook and prints the validation result and exact recipient list
// 2. with --launch, launches it and then polls the tracker every 20s, printing each status change,
//    until the "Creator outreach summary" is sent. You (or the evaluator) reply from the creator inboxes meanwhile.
import fs from "fs";
import path from "path";

const [base, file, flag] = process.argv.slice(2);
if (!base || !file) { console.error("usage: node scripts/live-test.mjs <app-url> <workbook.xlsx> [--launch]"); process.exit(1); }
const fd = new FormData();
fd.append("file", new Blob([fs.readFileSync(file)]), path.basename(file));
if (flag === "--launch") fd.append("launch", "true");
const res = await fetch(`${base.replace(/\/$/, "")}/api/campaigns`, { method: "POST", body: fd });
const body = await res.json();
console.log(`HTTP ${res.status}: ${body.message ?? body.error}`);
for (const e of body.errors ?? []) console.log(`  ✗ ${e.sheet} row ${e.row ?? "-"} ${e.field ?? ""}: ${e.message}`);
for (const r of body.preview?.recipients ?? []) console.log(`  → ${r.inviteCode}  ${r.email}  (offer ${r.standardFee}, max ${r.maxFee})`);
if (!body.launched) { if (body.launch_error) console.log("Launch refused:", body.launch_error); process.exit(body.ok ? 0 : 1); }

console.log(`Launched. Cutoff at ${body.cutoff_at}. Reply from the creator inboxes now; polling…`);
const seen = new Map();
for (;;) {
  await new Promise((r) => setTimeout(r, 20_000));
  const c = await (await fetch(`${base}/api/campaigns/${body.campaign_id}`)).json();
  for (const i of c.invitations ?? []) {
    const k = `${i.status}|${i.current_offer}|${i.agreed_fee}`;
    if (seen.get(i.invite_code) !== k) { seen.set(i.invite_code, k); console.log(`${new Date().toLocaleTimeString()}  ${i.invite_code}  ${i.status}  offer=${i.current_offer ?? "-"} agreed=${i.agreed_fee ?? "-"}  ${i.outcome_reason ?? ""}`); }
  }
  if (c.summary?.email_status === "ACCEPTED") { console.log("\nSummary email accepted by Gmail:\n" + c.summary.body); break; }
}
