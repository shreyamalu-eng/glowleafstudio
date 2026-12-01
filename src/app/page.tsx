import Link from "next/link";
import { ArrowRight, Upload } from "lucide-react";
import { ButtonLink, Card, CardHeader, Empty, PageHeader, Stat, StatusBadge } from "@/components/ui";
import { SetupNotice } from "@/components/setup-notice";
import { ACTION_LABELS, safeQuery, sql } from "@/lib/queries";
import { dateTime, duration, inr, timeAgo } from "@/lib/utils";

export const dynamic = "force-dynamic";

/* eslint-disable @typescript-eslint/no-explicit-any */
export default async function OverviewPage() {
  const { data, error } = await safeQuery(async () => {
    const [k] = await sql()`select
        (select count(*)::int from campaigns where status <> 'VALIDATION_FAILED') as campaigns,
        count(*)::int as invitations,
        count(*) filter (where status = 'CONFIRMED')::int as confirmed,
        count(*) filter (where status = 'DECLINED')::int as declined,
        count(*) filter (where status = 'NO_RESPONSE')::int as no_response,
        count(*) filter (where status in ('CONTACTED','NEGOTIATING','AWAITING_RESPONSE','CLARIFICATION'))::int as awaiting,
        coalesce(sum(agreed_fee) filter (where status = 'CONFIRMED'), 0)::float as spend,
        (select count(*)::int from escalations where status = 'OPEN') as open_escalations,
        (select avg(extract(epoch from (completed_at - launched_at)) / 60)::float from campaigns where completed_at is not null) as avg_minutes
      from invitations`;
    const activity = await sql()`select a.*, i.invite_code, c.name as campaign_name from audit_logs a
      left join invitations i on i.id = a.invitation_id left join campaigns c on c.id = a.campaign_id
      where a.action not in ('reminder.skipped') order by a.created_at desc limit 25`;
    const live = await sql()`select c.*, count(i.id)::int as total,
        count(*) filter (where i.status in ('CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED'))::int as done
      from campaigns c left join invitations i on i.campaign_id = c.id where c.status in ('READY','ACTIVE','FINALIZING')
      group by c.id order by c.created_at desc limit 5`;
    const escalations = await sql()`select e.id, e.reason, e.created_at, i.invite_code, cr.name as creator_name from escalations e
      join invitations i on i.id = e.invitation_id join creators cr on cr.id = i.creator_id where e.status = 'OPEN' order by e.created_at limit 5`;
    return { k, activity, live, escalations };
  }, { k: null as any, activity: [] as any[], live: [] as any[], escalations: [] as any[] });

  const k = data.k ?? {};
  return (
    <>
      <PageHeader title="Overview" description="Every invitation, confirmed or accounted for."
        action={<ButtonLink href="/campaigns/new"><Upload className="h-3.5 w-3.5" />Upload workbook</ButtonLink>} />
      <SetupNotice error={error} />

      <Card className="mb-6 grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-3 lg:grid-cols-5 [&>*]:bg-surface">
        <Stat label="Campaigns" value={k.campaigns ?? 0} />
        <Stat label="Invitations" value={k.invitations ?? 0} />
        <Stat label="Confirmed" value={k.confirmed ?? 0} tone="good" />
        <Stat label="Declined" value={k.declined ?? 0} />
        <Stat label="No response" value={k.no_response ?? 0} />
        <Stat label="Open escalations" value={k.open_escalations ?? 0} tone={k.open_escalations ? "warn" : "default"} />
        <Stat label="Awaiting replies" value={k.awaiting ?? 0} />
        <Stat label="Confirmed spend" value={inr(k.spend ?? 0)} />
        <Stat label="Avg. completion" value={k.avg_minutes ? `${Math.round(k.avg_minutes)} min` : "—"} hint="upload → summary" />
        <Stat label="Target" value="< 2 h" hint="per campaign" />
      </Card>

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader title="Activity" description="What the agents did, newest first." />
          {data.activity.length === 0 ? <Empty title="No activity yet" description="Upload a workbook to start a campaign." /> : (
            <ul className="divide-y divide-line">
              {data.activity.map((a: any) => (
                <li key={a.id} className="flex items-start gap-3 px-4 py-2.5 text-[13px]">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-forest/60" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2">
                      {a.invite_code && <Link href={`/campaigns/${a.campaign_id}/invitations/${encodeURIComponent(a.invite_code)}`} className="font-mono text-xs font-medium text-forest hover:underline">{a.invite_code}</Link>}
                      <span className="text-ink">{describe(a)}</span>
                    </div>
                    {a.campaign_name && <div className="truncate text-2xs text-ink-faint">{a.campaign_name}</div>}
                  </div>
                  <time className="shrink-0 text-2xs text-ink-faint" title={dateTime(a.created_at)}>{timeAgo(a.created_at)}</time>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Needs your decision" action={<Link href="/escalations" className="text-xs text-ink-faint hover:text-ink">All</Link>} />
            {data.escalations.length === 0 ? <Empty title="Nothing to decide" description="Escalations appear here when a creator asks for terms outside the brief." /> : (
              <ul className="divide-y divide-line">
                {data.escalations.map((e: any) => (
                  <li key={e.id}>
                    <Link href={`/escalations/${e.id}`} className="block px-4 py-2.5 hover:bg-muted/60">
                      <div className="flex items-center gap-2 text-[13px]"><span className="font-mono text-xs font-medium">{e.invite_code}</span><span>{e.creator_name}</span></div>
                      <div className="mt-0.5 line-clamp-2 text-xs text-ink-soft">{e.reason}</div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title="Live campaigns" />
            {data.live.length === 0 ? <Empty title="No live campaigns" /> : (
              <ul className="divide-y divide-line">
                {data.live.map((c: any) => (
                  <li key={c.id}>
                    <Link href={`/campaigns/${c.id}`} className="block px-4 py-3 hover:bg-muted/60">
                      <div className="flex items-center justify-between gap-2"><span className="truncate text-[13px] font-medium">{c.name}</span><StatusBadge status={c.status} /></div>
                      <div className="mt-2 h-1 overflow-hidden rounded bg-muted"><div className="h-full bg-forest" style={{ width: `${c.total ? (c.done / c.total) * 100 : 0}%` }} /></div>
                      <div className="mt-1 flex justify-between text-2xs text-ink-faint"><span>{c.done}/{c.total} accounted for</span>
                        <span>{c.cutoff_at ? `cutoff ${timeAgo(c.cutoff_at)}` : "not launched"}{c.launched_at && c.completed_at ? ` · ${duration(c.launched_at, c.completed_at)}` : ""}</span></div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <div className="border-t border-line px-4 py-2"><Link href="/campaigns" className="inline-flex items-center gap-1 text-xs text-ink-soft hover:text-ink">All campaigns <ArrowRight className="h-3 w-3" /></Link></div>
          </Card>
        </div>
      </div>
    </>
  );
}

function describe(a: any): string {
  const d = a.details ?? {};
  if (a.action === "agent.decision") return `Agent: ${String(d.intent ?? "").toLowerCase()} → ${String(d.decision ?? "").replace(/_/g, " ").toLowerCase()}${d.fee ? ` (${inr(d.fee)})` : ""}`;
  if (a.action === "email.accepted_by_gmail") return `${String(d.kind ?? "Email").replace(/_/g, " ").toLowerCase()} accepted by Gmail → ${(d.to ?? []).join(", ")}`;
  if (a.action === "email.received") return `Reply received from ${d.from ?? "unknown"}${d.kind && d.kind !== "REPLY" ? ` (${String(d.kind).toLowerCase().replace(/_/g, " ")})` : ""}`;
  if (a.action === "invitation.escalated") return `Escalated: ${d.reason ?? ""}`;
  if (a.action === "email.send_failed") return `Send failed: ${d.error ?? ""}`;
  return ACTION_LABELS[a.action] ?? a.action;
}
