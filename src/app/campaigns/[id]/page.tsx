import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardHeader, Notice, Orb, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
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

  const pct = invs.length ? Math.round((done / invs.length) * 100) : 0;
  const isEvent = c.kind === "EVENT";
  return (
    <>
      <PageHeader back={{ href: "/campaigns", label: "Campaigns" }} eyebrow={<span className="inline-flex items-center gap-2">Campaign <StatusBadge status={c.status} /></span>}
        title={c.name}
        description={<>{c.workbook_filename} · uploaded {dateTime(c.created_at)}{c.launched_at && <> · launched {dateTime(c.launched_at)} · cutoff {dateTime(c.cutoff_at)} ({timeAgo(c.cutoff_at)})</>}</>}
        action={c.status === "READY" ? <LaunchButton campaignId={c.id} count={invs.length} /> : ["ACTIVE", "FINALIZING"].includes(c.status) ? <SyncButton /> : null} />

      {c.status === "VALIDATION_FAILED" && <div className="mb-5"><Notice tone="error" title="This workbook was rejected">Nothing was sent to any creator. <Link href="/campaigns/new" className="font-semibold underline">Upload a corrected workbook</Link>.</Notice></div>}
      {c.status === "READY" && <div className="mb-5"><Notice tone="info" title="Ready to launch">{isEvent
        ? <>Review the guests below. Launching invites every guest (VIPs first), sends one reminder after {c.reminder_after_minutes} minutes, and closes RSVPs {c.cutoff_minutes} minutes after launch. Confirmations stop at {c.venue_capacity} seats; after that the host decides.</>
        : <>Review the recipients below. Launching sends each creator their invitation at the standard fee, schedules one reminder after {c.reminder_after_minutes} minutes, and closes the campaign {c.cutoff_minutes} minutes after launch.</>}</Notice></div>}

      {c.status === "VALIDATION_FAILED" || c.status === "READY" ? <ValidationReport validation={v} doNotContact={dnc} /> : (
        <>
          <div className="relative mb-5 overflow-hidden rounded-4xl bg-gradient-to-r from-[#FFF1EA] via-[#FFE6EE] to-[#EEE8FF] p-2">
            <div className="glow-blob -left-10 -top-16 h-48 w-48 opacity-40" />
            <div className="relative grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-3xl bg-night px-5 py-4 text-white">
                <div className="text-[32px] font-bold leading-none tabular">{pct}<span className="text-lg">%</span></div>
                <div className="mt-1.5 text-xs text-white/70">{done}/{invs.length} accounted for</div>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/15"><div className="h-full rounded-full bg-gradient-to-r from-glow-400 to-[#FF5E8A]" style={{ width: `${pct}%` }} /></div>
              </div>
              {[["Confirmed", count("CONFIRMED"), "text-[#11774A]"], ["Declined", count("DECLINED"), ""], ["No response", count("NO_RESPONSE"), ""], ["Escalated", count("ESCALATED"), count("ESCALATED") ? "text-glow-600" : ""]].map(([l, n, cls]) => (
                <div key={String(l)} className="rounded-3xl bg-white/80 px-5 py-4 backdrop-blur">
                  <div className={`text-[32px] font-bold leading-none tabular ${cls}`}>{n}</div><div className="mt-1.5 text-xs font-medium text-ink-faint">{l}</div>
                </div>
              ))}
              <div className="rounded-3xl bg-white/80 px-5 py-4 backdrop-blur">
                {isEvent
                  ? <><div className="text-[26px] font-bold leading-none tabular">{count("CONFIRMED")}<span className="text-base text-ink-faint">/{c.venue_capacity}</span></div><div className="mt-1.5 text-xs font-medium text-ink-faint">Seats filled</div></>
                  : <><div className="text-[26px] font-bold leading-none tabular">{inr(spend)}</div><div className="mt-1.5 text-xs font-medium text-ink-faint">Confirmed spend{c.completed_at ? ` · ${duration(c.launched_at, c.completed_at)}` : ""}</div></>}
              </div>
            </div>
          </div>

          <Card className="mb-5">
            <CardHeader title="Invitation tracker" description="Each row is an independent email conversation, so open one to read the thread." />
            <Table>
              <thead><tr><Th>{isEvent ? "Guest" : "Creator"}</Th><Th>Invite</Th><Th>Status</Th>{isEvent ? <Th>VIP</Th> : <><Th className="text-right">Standard</Th><Th className="text-right">On the table</Th><Th className="text-right">Agreed</Th></>}<Th>Emails</Th><Th>Last activity</Th></tr></thead>
              <tbody>{invs.map((i: any) => (
                <tr key={i.id} className="group">
                  <Td>
                    <Link href={`/campaigns/${c.id}/invitations/${encodeURIComponent(i.invite_code)}`} className="flex items-center gap-3">
                      <Orb name={i.creator_name} size={36} />
                      <span className="min-w-0"><span className="block font-semibold group-hover:text-glow">{i.creator_name}</span><span className="block truncate text-2xs text-ink-faint">{i.creator_email}</span></span>
                    </Link>
                  </Td>
                  <Td><span className="rounded-full bg-muted px-2.5 py-1 font-mono text-2xs font-semibold">{i.invite_code}</span></Td>
                  <Td><StatusBadge status={i.status} />{i.invite_status === "FAILED" && <div className="mt-1 text-2xs text-glow-700">send failing, retrying</div>}{i.outcome_reason && ["DECLINED", "NO_RESPONSE", "ESCALATED"].includes(i.status) && <div className="mt-1 max-w-[220px] truncate text-2xs text-ink-faint" title={i.outcome_reason}>{i.outcome_reason}</div>}</Td>
                  {isEvent ? <Td>{i.vip ? <span className="rounded-full bg-butter px-2.5 py-1 text-2xs font-bold text-[#8A5A00]">VIP</span> : <span className="text-ink-faint">—</span>}</Td> : <>
                  <Td className="text-right tabular text-ink-faint">{inr(i.standard_fee)}</Td>
                  <Td className="text-right tabular">{inr(i.current_offer)}{i.max_counter_sent && <div className="text-2xs text-ink-faint">max counter sent</div>}</Td>
                  <Td className="text-right text-[15px] font-bold tabular">{i.status === "CONFIRMED" ? inr(i.agreed_fee) : <span className="text-ink-faint">—</span>}</Td></>}
                  <Td className="whitespace-nowrap text-xs text-ink-soft tabular">{i.sent} out · {i.replies} in</Td>
                  <Td className="whitespace-nowrap text-xs text-ink-faint">{timeAgo(i.last_inbound_at ?? i.last_outbound_at ?? i.updated_at)}</Td>
                </tr>
              ))}</tbody>
            </Table>
          </Card>

          <div className="relative overflow-hidden rounded-4xl bg-night p-7 text-white">
            <div className="glow-blob -right-16 -top-16 h-56 w-56 opacity-50" />
            <div className="relative flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-[0.16em] text-glow-300">Creator outreach summary</div>
                <div className="mt-1 font-display text-3xl">{summary ? "Sent to your inbox" : "Live preview"}</div>
              </div>
              <div className="max-w-md text-right text-xs text-white/60">
                {summary ? <>Sent once to {summary.recipients.join(", ")} · {summary.email_status === "ACCEPTED" ? `sent ${dateTime(summary.sent_at)}` : `email ${String(summary.email_status ?? "queued").toLowerCase()}`}</> : "Emailed automatically, exactly once, when every invitation has an outcome."}
              </div>
            </div>
            <pre className="relative mt-5 overflow-x-auto rounded-2xl bg-white/5 px-5 py-4 font-mono text-[13px] leading-7 text-white/90">{summary?.body ?? buildSummaryClient(invs)}</pre>
          </div>
        </>
      )}
    </>
  );
}
