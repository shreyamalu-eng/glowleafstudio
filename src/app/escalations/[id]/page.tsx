import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardHeader, KV, Notice, Orb, PageHeader, StatusBadge } from "@/components/ui";
import { Conversation } from "@/components/conversation";
import { SetupNotice } from "@/components/setup-notice";
import { safeQuery, sql } from "@/lib/queries";
import { dateTime, inr } from "@/lib/utils";
import { DecisionForm } from "./decision-form";

export const dynamic = "force-dynamic";
/* eslint-disable @typescript-eslint/no-explicit-any */

export default async function EscalationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { data, error } = await safeQuery(async () => {
    const [e] = await sql()`select e.*, i.invite_code, i.campaign_id, i.status as inv_status, i.standard_fee, i.max_fee, i.current_offer, i.campaign_name, i.product,
        i.deliverables, i.manager_email, cr.name as creator_name, cr.email as creator_email, m.status as email_status, m.sent_at as email_sent_at, m.subject as email_subject
      from escalations e join invitations i on i.id = e.invitation_id join creators cr on cr.id = i.creator_id left join email_messages m on m.id = e.email_message_id
      where e.id = ${id}`;
    if (!e) return null;
    const messages = await sql()`select * from email_messages where invitation_id = ${e.invitation_id} and kind not in ('ESCALATION','SUMMARY')
      order by coalesce(sent_at, received_at, created_at)`;
    const decisions = await sql()`select * from manager_decisions where escalation_id = ${id} order by created_at`;
    return { e, messages, decisions };
  }, null as any);
  if (!error && !data) notFound();
  if (!data) return <SetupNotice error={error} />;
  const { e, messages, decisions } = data;
  const ai = e.ai_interpretation ?? {};
  return (
    <>
      <PageHeader back={{ href: "/escalations", label: "Escalations" }}
        eyebrow={<span className="inline-flex items-center gap-2">Escalation · {e.invite_code} <StatusBadge status={e.status} /></span>}
        title={<span className="flex items-center gap-4"><Orb name={e.creator_name} size={56} ring />{e.creator_name}</span>}
        description={<>{e.creator_name} · {e.campaign_name} · <Link href={`/campaigns/${e.campaign_id}/invitations/${encodeURIComponent(e.invite_code)}`} className="underline">invitation</Link></>} />
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Why this needs you" />
            <div className="space-y-3 px-4 py-3 text-[13px]">
              <p>{e.reason}</p>
              {e.creator_message && <blockquote className="whitespace-pre-wrap rounded-2xl rounded-tl-md border border-line bg-muted px-4 py-3 text-ink">{e.creator_message}</blockquote>}
              <div className="rounded-2xl bg-lavender px-4 py-3 text-xs text-[#4B33B5]">
                <span className="font-medium">AI interpretation:</span> {ai.intent ?? "—"}
                {ai.additional_terms?.length ? <> · terms: {ai.additional_terms.join(", ")}</> : null}
                {ai.requested_fee ? <> · requested {inr(ai.requested_fee)}</> : null}
                {ai.summary && <div className="mt-0.5 text-ink-faint">{ai.summary}</div>}
              </div>
              <p className="text-xs text-ink-soft"><span className="font-medium text-ink">Decision required:</span> {e.decision_required}</p>
            </div>
          </Card>
          <Card><CardHeader title="Full conversation" /><Conversation messages={messages} creatorName={e.creator_name} /></Card>
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader title="Commercials" />
            <div className="px-4 py-3"><KV items={[["Standard fee", inr(e.standard_fee)], ["Max approved", inr(e.max_fee)], ["On the table", inr(e.current_offer)],
              ["Product", e.product ?? e.campaign_name], ["Deliverables", e.deliverables], ["Invitation", <StatusBadge key="s" status={e.inv_status} />]]} /></div>
          </Card>
          <Card>
            <CardHeader title="Manager email" description={`${e.email_subject ?? ""} → ${e.manager_email}`} />
            <div className="px-4 py-3 text-xs"><StatusBadge status={e.email_status ?? "QUEUED"} /> {e.email_sent_at && <span className="ml-2 text-ink-faint">{dateTime(e.email_sent_at)}</span>}</div>
          </Card>
          <Card>
            <CardHeader title="Decision" />
            {e.status === "OPEN" ? <DecisionForm escalationId={e.id} /> : (
              <div className="space-y-2 px-4 py-3 text-[13px]">
                <Notice tone="good" title="Resolved">{dateTime(e.resolved_at)}</Notice>
                {decisions.map((d: any) => <div key={d.id}><span className="font-mono text-xs">{d.decision}</span>{d.notes && <p className="text-xs text-ink-soft">{d.notes}</p>}</div>)}
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
