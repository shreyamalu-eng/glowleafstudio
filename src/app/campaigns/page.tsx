import Link from "next/link";
import { Upload } from "lucide-react";
import { ButtonLink, Card, Empty, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
import { SetupNotice } from "@/components/setup-notice";
import { safeQuery, sql } from "@/lib/queries";
import { dateTime, duration, inr } from "@/lib/utils";

export const dynamic = "force-dynamic";
/* eslint-disable @typescript-eslint/no-explicit-any */

export default async function CampaignsPage() {
  const { data, error } = await safeQuery(() => sql()`select c.*, count(i.id)::int as total,
      count(*) filter (where i.status = 'CONFIRMED')::int as confirmed,
      count(*) filter (where i.status in ('CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED'))::int as done,
      coalesce(sum(i.agreed_fee) filter (where i.status = 'CONFIRMED'), 0)::float as spend,
      count(*) filter (where i.status = 'ESCALATED')::int as escalated
    from campaigns c left join invitations i on i.campaign_id = c.id group by c.id order by c.created_at desc limit 200`, [] as any[]);
  return (
    <>
      <PageHeader title="Campaigns" description="One workbook per campaign upload. Each invitation runs its own agent."
        action={<ButtonLink href="/campaigns/new"><Upload className="h-3.5 w-3.5" />New campaign</ButtonLink>} />
      <SetupNotice error={error} />
      <Card>
        {data.length === 0 ? <Empty title="No campaigns yet" description="Upload the creator workbook to validate it and preview the outreach." action={<ButtonLink href="/campaigns/new">Upload workbook</ButtonLink>} /> : (
          <Table>
            <thead><tr><Th>Campaign</Th><Th>Status</Th><Th>Progress</Th><Th className="text-right">Confirmed</Th><Th className="text-right">Spend</Th><Th>Uploaded</Th><Th>Time to close</Th></tr></thead>
            <tbody>
              {data.map((c: any) => (
                <tr key={c.id} className="hover:bg-muted/40">
                  <Td><Link href={`/campaigns/${c.id}`} className="font-medium text-ink hover:text-forest">{c.name}</Link><div className="text-2xs text-ink-faint">{c.workbook_filename}</div></Td>
                  <Td><StatusBadge status={c.status} />{c.escalated > 0 && <span className="ml-1.5 text-2xs text-red-700">{c.escalated} escalated</span>}</Td>
                  <Td>{c.status === "VALIDATION_FAILED" ? <span className="text-xs text-ink-faint">—</span> : (
                    <div className="flex items-center gap-2"><div className="h-1 w-24 overflow-hidden rounded bg-muted"><div className="h-full bg-forest" style={{ width: `${c.total ? (c.done / c.total) * 100 : 0}%` }} /></div><span className="text-xs tabular text-ink-soft">{c.done}/{c.total}</span></div>)}
                  </Td>
                  <Td className="text-right tabular">{c.confirmed}</Td>
                  <Td className="text-right tabular">{inr(c.spend)}</Td>
                  <Td className="text-xs text-ink-soft">{dateTime(c.created_at)}</Td>
                  <Td className="text-xs text-ink-soft">{duration(c.launched_at, c.completed_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
