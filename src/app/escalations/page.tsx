import Link from "next/link";
import { Card, Empty, Orb, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
import { SetupNotice } from "@/components/setup-notice";
import { safeQuery, sql } from "@/lib/queries";
import { inr, timeAgo } from "@/lib/utils";

export const dynamic = "force-dynamic";
/* eslint-disable @typescript-eslint/no-explicit-any */

export default async function EscalationsPage() {
  const { data, error } = await safeQuery(() => sql()`select e.*, i.invite_code, i.campaign_id, i.current_offer, i.max_fee, cr.name as creator_name, c.name as campaign_name,
      m.status as email_status, (select decision from manager_decisions d where d.escalation_id = e.id order by created_at desc limit 1) as decision
    from escalations e join invitations i on i.id = e.invitation_id join creators cr on cr.id = i.creator_id join campaigns c on c.id = e.campaign_id
    left join email_messages m on m.id = e.email_message_id order by (e.status = 'OPEN') desc, e.created_at desc limit 200`, [] as any[]);
  return (
    <>
      <PageHeader eyebrow="Needs you" title="Escalations" description="Decisions the agents are not allowed to make: extra terms, delivery failures and anything they couldn't interpret." />
      <SetupNotice error={error} />
      <Card>
        {data.length === 0 ? <Empty title="No escalations" description="When a creator asks for exclusivity, ad usage rights or other terms outside the brief, it lands here and the manager is emailed." /> : (
          <Table>
            <thead><tr><Th>Invite</Th><Th>Creator</Th><Th>Campaign</Th><Th>Reason</Th><Th>Fee on table</Th><Th>Manager email</Th><Th>Status</Th><Th>Raised</Th></tr></thead>
            <tbody>{data.map((e: any) => (
              <tr key={e.id} className="hover:bg-muted/40">
                <Td><Link href={`/escalations/${e.id}`} className="rounded-full bg-muted px-2.5 py-1 font-mono text-2xs font-semibold hover:bg-blush">{e.invite_code}</Link></Td>
                <Td><Link href={`/escalations/${e.id}`} className="flex items-center gap-3"><Orb name={e.creator_name} size={34} /><span className="font-semibold hover:text-glow">{e.creator_name}</span></Link></Td>
                <Td className="text-xs text-ink-soft">{e.campaign_name}</Td>
                <Td className="max-w-xs"><div className="line-clamp-2 text-xs">{e.reason}</div></Td>
                <Td className="tabular text-xs">{inr(e.current_offer)} <span className="text-ink-faint">/ max {inr(e.max_fee)}</span></Td>
                <Td><StatusBadge status={e.email_status ?? "QUEUED"} /></Td>
                <Td><StatusBadge status={e.status} />{e.decision && <div className="text-2xs text-ink-faint">{e.decision.replace(/_/g, " ").toLowerCase()}</div>}</Td>
                <Td className="text-xs text-ink-soft">{timeAgo(e.created_at)}</Td>
              </tr>
            ))}</tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
