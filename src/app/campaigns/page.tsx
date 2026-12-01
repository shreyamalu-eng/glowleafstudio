import Link from "next/link";
import { ArrowUpRight, Plus } from "lucide-react";
import { ButtonLink, Card, Empty, OrbStack, PageHeader, PillTabs, Progress, StatusBadge } from "@/components/ui";
import { SetupNotice } from "@/components/setup-notice";
import { safeQuery, sql } from "@/lib/queries";
import { dateTime, inr } from "@/lib/utils";

export const dynamic = "force-dynamic";
/* eslint-disable @typescript-eslint/no-explicit-any */

const COVERS = [
  "from-[#FFB36B] via-[#FF6B4A] to-[#FF5E8A]", "from-[#C9B8FF] via-[#A98BFF] to-[#FF9EC4]", "from-[#9EE7C1] via-[#5ED3A0] to-[#9CCBFF]",
  "from-[#FFE08A] via-[#FFB36B] to-[#FF8A66]", "from-[#9CCBFF] via-[#B9A5FF] to-[#FFC2A8]",
];

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const filter = sp.filter === "live" || sp.filter === "done" || sp.filter === "failed" ? sp.filter : "all";
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const { data, error } = await safeQuery(() => sql()`select c.*, count(i.id)::int as total,
      count(*) filter (where i.status = 'CONFIRMED')::int as confirmed,
      count(*) filter (where i.status in ('CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED'))::int as done,
      coalesce(sum(i.agreed_fee) filter (where i.status = 'CONFIRMED'), 0)::float as spend,
      count(*) filter (where i.status = 'ESCALATED')::int as escalated,
      coalesce(array_agg(cr.name order by i.sort_order) filter (where cr.name is not null), '{}') as creators
    from campaigns c left join invitations i on i.campaign_id = c.id left join creators cr on cr.id = i.creator_id
    where (${q} = '' or c.name ilike ${like} or c.workbook_filename ilike ${like}
      or exists (select 1 from invitations i2 join creators c2 on c2.id = i2.creator_id where i2.campaign_id = c.id
        and (i2.invite_code ilike ${like} or c2.name ilike ${like} or c2.email ilike ${like})))
    group by c.id order by c.created_at desc limit 200`, [] as any[]);
  const rows = data.filter((c: any) => filter === "all" || (filter === "live" && ["READY", "ACTIVE", "FINALIZING"].includes(c.status))
    || (filter === "done" && c.status === "COMPLETED") || (filter === "failed" && c.status === "VALIDATION_FAILED"));
  const qs = (f: string) => `/campaigns?${new URLSearchParams({ ...(q ? { q } : {}), ...(f !== "all" ? { filter: f } : {}) })}`;
  const count = (pred: (c: any) => boolean) => data.filter(pred).length;

  return (
    <>
      <PageHeader eyebrow="Campaigns" title={q ? <>Results for <span className="italic text-glow">“{q}”</span></> : "Your campaigns"}
        description="One workbook per upload. Every invitation runs its own email agent."
        action={<ButtonLink href="/campaigns/new" size="lg"><Plus className="h-4 w-4" />New campaign</ButtonLink>} />
      <SetupNotice error={error} />
      <div className="mb-6">
        <PillTabs active={qs(filter)} tabs={[
          { href: qs("all"), label: "All", count: data.length },
          { href: qs("live"), label: "Live", count: count((c) => ["READY", "ACTIVE", "FINALIZING"].includes(c.status)) },
          { href: qs("done"), label: "Completed", count: count((c) => c.status === "COMPLETED") },
          { href: qs("failed"), label: "Rejected", count: count((c) => c.status === "VALIDATION_FAILED") },
        ]} />
      </div>

      {rows.length === 0 ? (
        <Card><Empty title={q ? "Nothing matches" : "No campaigns yet"} description={q ? "Try a campaign name, creator name, email or invite ID." : "Upload the creator workbook to validate it and preview the outreach."}
          action={<ButtonLink href="/campaigns/new">Upload workbook</ButtonLink>} /></Card>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((c: any, idx: number) => (
            <Link key={c.id} href={`/campaigns/${c.id}`} className="group">
              <Card className="h-full overflow-hidden p-2 transition-all group-hover:-translate-y-0.5 group-hover:shadow-frame">
                <div className={`relative h-28 overflow-hidden rounded-[20px] bg-gradient-to-br ${c.status === "VALIDATION_FAILED" ? "from-[#EDE6E0] to-[#F6EDE6]" : COVERS[idx % COVERS.length]}`}>
                  <div className="absolute -bottom-10 -right-6 h-32 w-32 rounded-full bg-white/25 blur-2xl" />
                  <div className="absolute left-3 top-3"><StatusBadge status={c.status} className="bg-white/90" /></div>
                  <span className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-night text-white opacity-0 transition-opacity group-hover:opacity-100"><ArrowUpRight className="h-4 w-4" /></span>
                  {c.status !== "VALIDATION_FAILED" && <div className="absolute bottom-3 left-4 text-[34px] font-bold leading-none text-white tabular">{c.total ? Math.round((c.done / c.total) * 100) : 0}<span className="text-lg">%</span></div>}
                </div>
                <div className="px-3 pb-3 pt-4">
                  <div className="truncate font-display text-[26px] leading-tight">{c.name}</div>
                  <div className="mt-0.5 truncate text-xs text-ink-faint">{c.workbook_filename} · {dateTime(c.created_at)}</div>
                  {c.status === "VALIDATION_FAILED" ? (
                    <p className="mt-4 rounded-2xl bg-blush px-3 py-2 text-xs text-glow-700">Workbook rejected. Nothing was sent.</p>
                  ) : (
                    <>
                      <Progress className="mt-4" value={c.total ? (c.done / c.total) * 100 : 0} />
                      <div className="mt-4 flex items-center justify-between">
                        <OrbStack names={c.creators} />
                        <div className="text-right">
                          <div className="text-sm font-bold tabular">{c.kind === "EVENT" ? `${c.confirmed}/${c.venue_capacity} seats` : inr(c.spend)}</div>
                          <div className="whitespace-nowrap text-2xs text-ink-faint">{c.kind === "EVENT" ? "event RSVP" : `${c.confirmed} confirmed`}{c.escalated ? ` · ${c.escalated} escalated` : ""}</div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
