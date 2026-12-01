import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardHeader, Notice, PageHeader, Stat, StatusBadge, Table, Td, Th } from "@/components/ui";
import { SetupNotice } from "@/components/setup-notice";
import { ValidationReport } from "@/components/validation-report";
import { safeQuery, sql } from "@/lib/queries";
import { buildSummaryClient } from "@/lib/summary";
import { dateTime, duration, inr, timeAgo } from "@/lib/utils";
import { LaunchButton, SyncButton } from "./actions";

export const dynamic = "force-dynamic";
/* eslint-disable @typescript-eslint/no-explicit-any */

export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { data, error } = await safeQuery(async () => {
    const [c] = await sql()`select * from campaigns where id = ${id}`;
    if (!c) return null;
    const invs = await sql()`select i.*, cr.name as creator_name, cr.email as creator_email, cr.creator_ref,
        (select count(*)::int from email_messages m where m.invitation_id = i.id and m.direction = 'OUTBOUND' and m.status = 'ACCEPTED' and m.kind not in ('ESCALATION','SUMMARY')) as sent,
        (select count(*)::int from email_messages m where m.invitation_id = i.id and m.direction = 'INBOUND' and m.kind = 'REPLY') as replies,
        (select status from email_messages m where m.invitation_id = i.id and m.kind = 'INVITE' order by created_at limit 1) as invite_status
      from invitations i join creators cr on cr.id = i.creator_id where i.campaign_id = ${id} order by i.sort_order`;
    const [summary] = await sql()`select s.*, m.status as email_status, m.sent_at, m.error from campaign_summaries s left join email_messages m on m.id = s.email_message_id where s.campaign_id = ${id}`;
    const dnc = (await sql()`select d.email_normalized from do_not_contact d join creators cr on cr.email_normalized = d.email_normalized
      where cr.campaign_id = ${id}`).map((r: any) => r.email_normalized as string);
    return { c, invs, summary, dnc };
  }, null as any);
  if (!error && !data) notFound();
  if (!data) return <SetupNotice error={error} />;
  const { c, invs, summary, dnc } = data;
  const v = c.validation ?? {};
  const count = (s: string) => invs.filter((i: any) => i.status === s).length;
  const done = invs.filter((i: any) => ["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"].includes(i.status)).length;
  const spend = invs.filter((i: any) => i.status === "CONFIRMED").reduce((s: number, i: any) => s + Number(i.agreed_fee), 0);

  return (
    <>
      <PageHeader back={{ href: "/campaigns", label: "Campaigns" }}
        title={<span className="flex items-center gap-2">{c.name} <StatusBadge status={c.status} /></span>}
        description={<>{c.workbook_filename} · uploaded {dateTime(c.created_at)}{c.launched_at && <> · launched {dateTime(c.launched_at)} · cutoff {dateTime(c.cutoff_at)} ({timeAgo(c.cutoff_at)})</>}</>}
        action={c.status === "READY" ? <LaunchButton campaignId={c.id} count={invs.length} /> : ["ACTIVE", "FINALIZING"].includes(c.status) ? <SyncButton /> : null} />

      {c.status === "VALIDATION_FAILED" && <div className="mb-4"><Notice tone="error" title="This workbook was rejected">Nothing was sent to any creator. <Link href="/campaigns/new" className="underline">Upload a corrected workbook</Link>.</Notice></div>}
      {c.status === "READY" && <div className="mb-4"><Notice tone="info" title="Ready to launch">Review the recipients below. Launching sends each creator their invitation at the standard fee, schedules one reminder after {c.reminder_after_minutes} minutes, and closes the campaign {c.cutoff_minutes} minutes after launch.</Notice></div>}

      {c.status === "VALIDATION_FAILED" || c.status === "READY" ? <ValidationReport validation={v} doNotContact={dnc} /> : (
        <>
          <Card className="mb-6">
            <div className="grid grid-cols-2 divide-x divide-line sm:grid-cols-6">
              <Stat label="Accounted for" value={`${done}/${invs.length}`} />
              <Stat label="Confirmed" value={count("CONFIRMED")} tone="good" />
              <Stat label="Declined" value={count("DECLINED")} />
              <Stat label="No response" value={count("NO_RESPONSE")} />
              <Stat label="Escalated" value={count("ESCALATED")} tone={count("ESCALATED") ? "warn" : "default"} />
              <Stat label="Confirmed spend" value={inr(spend)} hint={c.completed_at ? `closed in ${duration(c.launched_at, c.completed_at)}` : undefined} />
            </div>
            <div className="h-1 bg-muted"><div className="h-full bg-forest transition-all" style={{ width: `${invs.length ? (done / invs.length) * 100 : 0}%` }} /></div>
          </Card>

          <Card className="mb-6">
            <CardHeader title="Invitation tracker" description="Each row is an independent email conversation." />
            <Table>
              <thead><tr><Th>Invite</Th><Th>Creator</Th><Th>Status</Th><Th className="text-right">Standard</Th><Th className="text-right">On the table</Th><Th className="text-right">Agreed</Th><Th>Emails</Th><Th>Last activity</Th></tr></thead>
              <tbody>{invs.map((i: any) => (
                <tr key={i.id} className="hover:bg-muted/40">
                  <Td><Link href={`/campaigns/${c.id}/invitations/${encodeURIComponent(i.invite_code)}`} className="font-mono text-xs font-medium text-forest hover:underline">{i.invite_code}</Link></Td>
                  <Td><div>{i.creator_name}</div><div className="font-mono text-2xs text-ink-faint">{i.creator_email}</div></Td>
                  <Td><StatusBadge status={i.status} />{i.invite_status === "FAILED" && <div className="text-2xs text-red-700">send failing — retrying</div>}{i.outcome_reason && ["DECLINED", "NO_RESPONSE", "ESCALATED"].includes(i.status) && <div className="max-w-[220px] truncate text-2xs text-ink-faint" title={i.outcome_reason}>{i.outcome_reason}</div>}</Td>
                  <Td className="text-right tabular text-ink-soft">{inr(i.standard_fee)}</Td>
                  <Td className="text-right tabular">{inr(i.current_offer)}{i.max_counter_sent && <div className="text-2xs text-ink-faint">max counter sent</div>}</Td>
                  <Td className="text-right tabular font-medium">{i.status === "CONFIRMED" ? inr(i.agreed_fee) : "—"}</Td>
                  <Td className="text-xs text-ink-soft tabular">{i.sent} out · {i.replies} in</Td>
                  <Td className="text-xs text-ink-soft">{timeAgo(i.last_inbound_at ?? i.last_outbound_at ?? i.updated_at)}</Td>
                </tr>
              ))}</tbody>
            </Table>
          </Card>

          <Card>
            <CardHeader title="Creator outreach summary" description={summary ? `Sent once to ${summary.recipients.join(", ")} · ${summary.email_status === "ACCEPTED" ? `accepted by Gmail ${dateTime(summary.sent_at)}` : `email ${String(summary.email_status ?? "queued").toLowerCase()}`}` : "Sent automatically once every invitation has an outcome. Live preview:"} />
            <pre className="overflow-x-auto px-4 py-3 font-mono text-xs leading-6">{summary?.body ?? buildSummaryClient(invs)}</pre>
          </Card>
        </>
      )}
    </>
  );
}
