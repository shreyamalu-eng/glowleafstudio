import Link from "next/link";
import { AlertTriangle, ArrowRight, CheckCircle2, Clock3, IndianRupee, Megaphone, MessageCircle, Plus, Send, Timer, XCircle } from "lucide-react";
import { ButtonLink, Card, CardHeader, Empty, IconTile, Orb, Progress, StatusBadge } from "@/components/ui";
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
        count(*) filter (where status in ('CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED'))::int as accounted,
        count(*) filter (where status in ('CONTACTED','NEGOTIATING','AWAITING_RESPONSE','CLARIFICATION'))::int as awaiting,
        coalesce(sum(agreed_fee) filter (where status = 'CONFIRMED'), 0)::float as spend,
        (select count(*)::int from escalations where status = 'OPEN') as open_escalations,
        (select avg(extract(epoch from (completed_at - launched_at)) / 60)::float from campaigns where completed_at is not null) as avg_minutes
      from invitations`;
    const talking = await sql()`select i.invite_code, i.campaign_id, i.status, cr.name from invitations i join creators cr on cr.id = i.creator_id
      where i.status in ('CONTACTED','NEGOTIATING','AWAITING_RESPONSE','CLARIFICATION') order by coalesce(i.last_inbound_at, i.last_outbound_at) desc nulls last limit 8`;
    const activity = await sql()`select a.*, i.invite_code, c.name as campaign_name, cr.name as creator_name from audit_logs a
      left join invitations i on i.id = a.invitation_id left join creators cr on cr.id = i.creator_id left join campaigns c on c.id = a.campaign_id
      where a.action not in ('reminder.skipped') order by a.created_at desc limit 14`;
    const live = await sql()`select c.*, count(i.id)::int as total,
        count(*) filter (where i.status in ('CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED'))::int as done
      from campaigns c left join invitations i on i.campaign_id = c.id where c.status in ('READY','ACTIVE','FINALIZING')
      group by c.id order by c.created_at desc limit 4`;
    const escalations = await sql()`select e.id, e.reason, e.created_at, i.invite_code, cr.name as creator_name from escalations e
      join invitations i on i.id = e.invitation_id join creators cr on cr.id = i.creator_id where e.status = 'OPEN' order by e.created_at limit 4`;
    return { k, talking, activity, live, escalations };
  }, { k: null as any, talking: [] as any[], activity: [] as any[], live: [] as any[], escalations: [] as any[] });

  const k = data.k ?? {};
  const rate = k.accounted ? Math.round((k.confirmed / k.accounted) * 100) : 0;
  const hour = Number(new Date().toLocaleString("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }));
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[52px] leading-none tracking-tight">{greeting} <span className="italic text-glow">✦</span></h1>
          <p className="mt-3 text-[14px] text-ink-soft">Every creator, confirmed or clearly accounted for, without you chasing anyone.</p>
        </div>
        <ButtonLink href="/campaigns/new" size="lg"><Plus className="h-4 w-4" />New campaign</ButtonLink>
      </div>
      <SetupNotice error={error} />

      {/* hero row */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1.6fr)]">
        <div className="relative overflow-hidden rounded-4xl bg-gradient-to-br from-[#FF8A5B] via-glow to-[#FF5E8A] p-7 text-white shadow-glow">
          <div className="glow-blob -bottom-16 -right-10 h-56 w-56 opacity-60" style={{ background: "radial-gradient(circle, #FFD3A8, #A98BFF 70%, transparent)" }} />
          <div className="relative flex h-full flex-col">
            <div className="text-xs font-semibold uppercase tracking-[0.16em] text-white/80">Confirmed rate</div>
            <div className="mt-4 text-[88px] font-bold leading-none tracking-tighter tabular">{rate}<span className="text-5xl align-top">%</span></div>
            <div className="mt-2 text-sm text-white/85">of invitations with an outcome are confirmed deals</div>
            <div className="mt-auto grid grid-cols-3 gap-3 pt-8">
              {[["Confirmed", k.confirmed ?? 0], ["Spend", inr(k.spend ?? 0)], ["Avg. close", k.avg_minutes ? `${Math.round(k.avg_minutes)}m` : "—"]].map(([l, v]) => (
                <div key={String(l)} className="rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
                  <div className="text-lg font-bold tabular">{v}</div><div className="text-2xs text-white/75">{l}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <Card className="flex flex-col">
          <CardHeader title="In conversation" description="Creators the agents are talking to right now"
            action={<Link href="/campaigns" className="inline-flex items-center gap-1 text-xs font-semibold text-glow hover:text-glow-700">All campaigns <ArrowRight className="h-3.5 w-3.5" /></Link>} />
          {data.talking.length === 0 ? <Empty title="All quiet" description="When a campaign is live, creators being negotiated with appear here." /> : (
            <div className="flex gap-5 overflow-x-auto px-6 pb-6 pt-2">
              {data.talking.map((t: any) => (
                <Link key={t.campaign_id + t.invite_code} href={`/campaigns/${t.campaign_id}/invitations/${encodeURIComponent(t.invite_code)}`} className="group flex w-[76px] shrink-0 flex-col items-center text-center">
                  <Orb name={t.name} size={60} ring />
                  <span className="mt-2 w-full truncate text-xs font-semibold text-ink group-hover:text-glow">{t.name.split(" ")[0]}</span>
                  <span className="text-2xs text-ink-faint">{t.invite_code}</span>
                </Link>
              ))}
            </div>
          )}
          <div className="mt-auto grid grid-cols-2 gap-3 border-t border-line/70 p-5 sm:grid-cols-4">
            <Mini icon={<Megaphone className="h-[18px] w-[18px]" />} tone="lavender" label="Campaigns" value={k.campaigns ?? 0} />
            <Mini icon={<Send className="h-[18px] w-[18px]" />} tone="sky" label="Invitations" value={k.invitations ?? 0} />
            <Mini icon={<Clock3 className="h-[18px] w-[18px]" />} tone="butter" label="Awaiting replies" value={k.awaiting ?? 0} />
            <Mini icon={<AlertTriangle className="h-[18px] w-[18px]" />} tone="coral" label="Need you" value={k.open_escalations ?? 0} />
          </div>
        </Card>
      </div>

      {/* outcome tiles */}
      <div className="mt-5 grid grid-cols-2 gap-5 md:grid-cols-4">
        <Tile icon={<CheckCircle2 className="h-5 w-5" />} tone="mint" label="Confirmed" value={k.confirmed ?? 0} />
        <Tile icon={<XCircle className="h-5 w-5" />} tone="lavender" label="Declined" value={k.declined ?? 0} />
        <Tile icon={<Timer className="h-5 w-5" />} tone="butter" label="No response" value={k.no_response ?? 0} />
        <Tile icon={<IndianRupee className="h-5 w-5" />} tone="coral" label="Confirmed spend" value={inr(k.spend ?? 0)} />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Activity" description="What the agents did, newest first" />
          {data.activity.length === 0 ? <Empty title="No activity yet" description="Upload a workbook to start a campaign." /> : (
            <ul className="px-3 pb-3">
              {data.activity.map((a: any) => (
                <li key={a.id} className="flex items-center gap-3 rounded-2xl px-3 py-2.5 hover:bg-muted">
                  {a.creator_name ? <Orb name={a.creator_name} size={34} /> : <IconTile size="sm" tone={a.action.startsWith("campaign") ? "lavender" : "sky"}><MessageCircle className="h-4 w-4" /></IconTile>}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] text-ink">
                      {a.invite_code && <Link href={`/campaigns/${a.campaign_id}/invitations/${encodeURIComponent(a.invite_code)}`} className="mr-1.5 font-semibold text-glow hover:underline">{a.invite_code}</Link>}
                      {describe(a)}
                    </div>
                    {a.campaign_name && <div className="truncate text-2xs text-ink-faint">{a.campaign_name}</div>}
                  </div>
                  <time className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-ink-faint" title={dateTime(a.created_at)}>{timeAgo(a.created_at)}</time>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="min-w-0 space-y-5">
          <Card className="overflow-hidden">
            <CardHeader title="Needs your decision" icon={<IconTile size="sm" tone="coral"><AlertTriangle className="h-4 w-4" /></IconTile>}
              action={<Link href="/escalations" className="text-xs font-semibold text-glow hover:text-glow-700">See all</Link>} />
            {data.escalations.length === 0 ? <p className="px-6 pb-6 text-[13px] text-ink-faint">Nothing to decide. Escalations appear here when a creator asks for terms outside the brief.</p> : (
              <ul className="space-y-2 px-4 pb-4">
                {data.escalations.map((e: any) => (
                  <li key={e.id}>
                    <Link href={`/escalations/${e.id}`} className="flex items-center gap-3 rounded-2xl bg-blush/60 p-3 hover:bg-blush">
                      <Orb name={e.creator_name} size={36} />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-semibold">{e.creator_name} <span className="font-medium text-ink-faint">· {e.invite_code}</span></div>
                        <div className="truncate text-xs text-ink-soft">{e.reason}</div>
                      </div>
                      <ArrowRight className="h-4 w-4 text-glow" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title="Live campaigns" />
            {data.live.length === 0 ? <p className="px-6 pb-6 text-[13px] text-ink-faint">No live campaigns.</p> : (
              <ul className="space-y-1 px-3 pb-4">
                {data.live.map((c: any) => (
                  <li key={c.id}>
                    <Link href={`/campaigns/${c.id}`} className="block rounded-2xl px-3 py-3 hover:bg-muted">
                      <div className="flex items-center justify-between gap-2"><span className="truncate text-[13px] font-semibold">{c.name}</span><StatusBadge status={c.status} /></div>
                      <Progress className="mt-3" value={c.total ? (c.done / c.total) * 100 : 0} />
                      <div className="mt-1.5 flex justify-between text-2xs text-ink-faint"><span>{c.done}/{c.total} accounted for</span>
                        <span>{c.cutoff_at ? `cutoff ${timeAgo(c.cutoff_at)}` : "not launched"}{c.launched_at && c.completed_at ? ` · ${duration(c.launched_at, c.completed_at)}` : ""}</span></div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function Mini({ icon, tone, label, value }: { icon: React.ReactNode; tone: "lavender" | "sky" | "butter" | "coral"; label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <IconTile tone={tone}>{icon}</IconTile>
      <div><div className="text-lg font-bold leading-none tabular">{value}</div><div className="mt-1 text-2xs text-ink-faint">{label}</div></div>
    </div>
  );
}

function Tile({ icon, tone, label, value }: { icon: React.ReactNode; tone: "mint" | "lavender" | "butter" | "coral"; label: string; value: React.ReactNode }) {
  return (
    <Card className="flex items-center gap-4 p-5">
      <IconTile tone={tone} size="lg">{icon}</IconTile>
      <div><div className="text-[26px] font-bold leading-none tracking-tight tabular">{value}</div><div className="mt-1.5 text-xs font-medium text-ink-faint">{label}</div></div>
    </Card>
  );
}

function describe(a: any): string {
  const d = a.details ?? {};
  if (a.action === "agent.decision") return `${String(d.intent ?? "").toLowerCase()} → ${String(d.decision ?? "").replace(/_/g, " ").toLowerCase()}${d.fee ? ` (${inr(d.fee)})` : ""}`;
  if (a.action === "email.accepted") return `${String(d.kind ?? "email").replace(/_/g, " ").toLowerCase()} sent to ${(d.to ?? []).join(", ")}`;
  if (a.action === "email.received") return `reply from ${d.from ?? "unknown"}${d.kind && d.kind !== "REPLY" ? ` (${String(d.kind).toLowerCase().replace(/_/g, " ")})` : ""}`;
  if (a.action === "invitation.escalated") return `escalated: ${d.reason ?? ""}`;
  if (a.action === "email.send_failed") return `send failed: ${d.error ?? ""}`;
  return ACTION_LABELS[a.action] ?? a.action;
}
