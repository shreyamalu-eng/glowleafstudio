import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardHeader, KV, Orb, PageHeader, StatusBadge } from "@/components/ui";
import { Conversation } from "@/components/conversation";
import { SetupNotice } from "@/components/setup-notice";
import { safeQuery, sql } from "@/lib/queries";
import { dateTime, inr, isoDate, timeAgo } from "@/lib/utils";

export const dynamic = "force-dynamic";
/* eslint-disable @typescript-eslint/no-explicit-any */

export default async function InvitationPage({ params }: { params: Promise<{ id: string; code: string }> }) {
  const { id, code } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { data, error } = await safeQuery(async () => {
    const [inv] = await sql()`select i.*, cr.name as creator_name, cr.email as creator_email, cr.creator_ref, cr.niche, cp.name as cp_name
      from invitations i join creators cr on cr.id = i.creator_id join campaigns cp on cp.id = i.campaign_id
      where i.campaign_id = ${id} and i.invite_code = ${decodeURIComponent(code)}`;
    if (!inv) return null;
    const messages = await sql()`select * from email_messages where invitation_id = ${inv.id} order by coalesce(sent_at, received_at, created_at)`;
    const events = await sql()`select * from negotiation_events where invitation_id = ${inv.id} order by created_at`;
    const escalations = await sql()`select * from escalations where invitation_id = ${inv.id} order by created_at desc`;
    const jobs = await sql()`select job_type, run_at, status from scheduled_jobs where invitation_id = ${inv.id} and status = 'PENDING' order by run_at`;
    return { inv, messages, events, escalations, jobs };
  }, null as any);
  if (!error && !data) notFound();
  if (!data) return <SetupNotice error={error} />;
  const { inv, messages, events, escalations, jobs } = data;
  const creatorMsgs = messages.filter((m: any) => m.kind !== "ESCALATION" && m.kind !== "SUMMARY");
  const managerMsgs = messages.filter((m: any) => m.kind === "ESCALATION");

  return (
    <>
      <PageHeader back={{ href: `/campaigns/${id}`, label: inv.cp_name }}
        eyebrow={<span className="inline-flex items-center gap-2">{inv.invite_code} <StatusBadge status={inv.status} /></span>}
        title={<span className="flex items-center gap-4"><Orb name={inv.creator_name} size={56} ring />{inv.creator_name}</span>}
        description={<span className="font-mono text-xs">{inv.creator_email}</span>} />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Email conversation" description={inv.root_rfc_message_id ? <>Thread <span className="font-mono">{inv.root_rfc_message_id}</span> · replies to <span className="font-mono">+{inv.reply_token}</span></> : "Not sent yet"} />
            <Conversation messages={creatorMsgs} creatorName={inv.creator_name} />
          </Card>
          {managerMsgs.length > 0 && <Card><CardHeader title="Manager escalation emails" /><Conversation messages={managerMsgs} /></Card>}
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader title="Agent state" />
            <div className="px-4 py-3">
              <KV items={[
                ["Status", <StatusBadge key="s" status={inv.status} />],
                ["Outcome", inv.outcome_reason ?? "—"],
                ["Standard fee", inr(inv.standard_fee)],
                ["Max approved", inr(inv.max_fee)],
                ["On the table", inr(inv.current_offer)],
                ["Agreed fee", inv.status === "CONFIRMED" ? inr(inv.agreed_fee) : "—"],
                ["Max counter sent", inv.max_counter_sent ? "Yes (only one allowed)" : "No"],
                ["Clarifications", `${inv.clarification_count} / 1`],
                ["Reminders", `${inv.reminder_count} / 1`],
                ["Replies processed", inv.inbound_count],
                ["Next action", inv.next_action ? `${inv.next_action.replace(/_/g, " ").toLowerCase()}${inv.next_action_at ? ` (${timeAgo(inv.next_action_at)})` : ""}` : "—"],
              ]} />
            </div>
          </Card>
          <Card>
            <CardHeader title="Brief" />
            <div className="px-4 py-3">
              <KV items={[["Campaign", inv.campaign_name], ["Product", inv.product ?? "—"], ["Deliverables", inv.deliverables],
                ["Posting deadline", isoDate(inv.posting_deadline)], ["Manager", inv.manager_email], ["Niche", inv.niche ?? "—"]]} />
            </div>
          </Card>
          <Card>
            <CardHeader title="Negotiation log" />
            <ol className="space-y-2 px-4 py-3 text-xs">
              {events.length === 0 && <li className="text-ink-faint">No events yet.</li>}
              {events.map((e: any) => (
                <li key={e.id} className="flex gap-2">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-glow" />
                  <div><span className="font-mono font-medium">{e.event_type}</span>{e.fee ? <> · {inr(e.fee)}</> : null}
                    <div className="text-2xs text-ink-faint">{e.from_status} → {e.to_status} · {dateTime(e.created_at)}</div></div>
                </li>
              ))}
            </ol>
          </Card>
          {(jobs.length > 0 || escalations.length > 0) && (
            <Card>
              <CardHeader title="Scheduled & escalations" />
              <ul className="space-y-1.5 px-4 py-3 text-xs">
                {jobs.map((j: any, i: number) => <li key={i}>{j.job_type.replace(/_/g, " ").toLowerCase()} · {dateTime(j.run_at)}</li>)}
                {escalations.map((e: any) => <li key={e.id}><Link className="font-semibold text-glow hover:underline" href={`/escalations/${e.id}`}>Escalation</Link> · <StatusBadge status={e.status} /> · {e.reason}</li>)}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
