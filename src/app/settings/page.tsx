import { Card, CardHeader, IconTile, KV, Notice, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
import { Activity, Inbox, ListChecks, ShieldOff, SlidersHorizontal } from "lucide-react";
import { SetupNotice } from "@/components/setup-notice";
import { SyncButton } from "@/app/campaigns/[id]/actions";
import { ACTION_LABELS, safeQuery, sql } from "@/lib/queries";
import { env } from "@/lib/env";
import { dateTime, timeAgo } from "@/lib/utils";
import { SettingsForm } from "./settings-form";

export const dynamic = "force-dynamic";
/* eslint-disable @typescript-eslint/no-explicit-any */

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const q = await searchParams;
  const { data, error } = await safeQuery(async () => {
    const [mail] = await sql()`select * from mail_state where id = 1`;
    const [settings] = await sql()`select * from app_settings where id = 1`;
    const dnc = await sql()`select * from do_not_contact order by created_at desc limit 100`;
    const logs = await sql()`select * from audit_logs order by created_at desc limit 15`;
    const [jobs] = await sql()`select count(*) filter (where status = 'PENDING')::int as pending, count(*) filter (where status = 'FAILED')::int as failed,
      count(*) filter (where status = 'RUNNING')::int as running, min(run_at) filter (where status = 'PENDING') as next_run from scheduled_jobs`;
    const [stats] = await sql()`select count(*) filter (where direction = 'OUTBOUND' and status = 'ACCEPTED')::int as sent,
      count(*) filter (where direction = 'OUTBOUND' and delivery_status = 'delivered')::int as delivered,
      count(*) filter (where direction = 'OUTBOUND' and status in ('QUEUED','SENDING'))::int as queued,
      count(*) filter (where direction = 'OUTBOUND' and status in ('FAILED','BOUNCED'))::int as failed,
      count(*) filter (where direction = 'INBOUND')::int as received from email_messages`;
    return { mail, settings, dnc, logs, jobs, stats };
  }, null as any);
  const mailbox = await safeMailboxStatus();

  return (
    <>
      <PageHeader eyebrow="Settings" title="Studio settings" description="Your sending mailbox, the background engine and the negotiation rules." />
      <SetupNotice error={error} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader icon={<IconTile size="sm" tone="coral"><Inbox className="h-4 w-4" /></IconTile>} title="Mailbox" description="Creator emails are sent from this mailbox (SMTP) and replies are read from its inbox (IMAP). Each invitation gets its own plus-address for replies." />
          <div className="px-4 py-3">
            <KV items={[
              ["Sender identity", <span key="e" className="font-mono">{env.mailUser() ?? "MAIL_USER not set"}</span>],
              ["Reply addresses", <span key="r" className="font-mono text-xs">{env.mailUser() ? env.mailUser()!.replace("@", "+<invite-token>@") : "—"}</span>],
              ["Login", mailbox.ok ? <StatusBadge key="l" status="CONNECTED" /> : <span key="l" className="text-xs text-red-700">{mailbox.error}</span>],
              ["Servers", <span key="s" className="font-mono text-xs">{process.env.MAIL_SMTP_HOST || "smtp.gmail.com"} · {process.env.MAIL_IMAP_HOST || "imap.gmail.com"}</span>],
              ["Inbox sync", <span key="p">last checked {timeAgo(data?.mail?.last_poll_at)} (every minute){data?.mail?.last_poll_error && <span className="block text-2xs text-red-700">{data.mail.last_poll_error}</span>}</span>],
            ]} />
            {!mailbox.ok && <div className="mt-3"><Notice tone="warn">Campaigns can&apos;t launch until the mailbox login works. Set MAIL_USER and MAIL_PASSWORD (a Gmail app password) in the deployment settings.</Notice></div>}
          </div>
        </Card>
        <Card>
          <CardHeader icon={<IconTile size="sm" tone="sky"><Activity className="h-4 w-4" /></IconTile>} title="Email processing" action={<SyncButton />} />
          <div className="px-4 py-3">
            <KV items={[
              ["Emails sent", data?.stats?.sent ?? 0], ["Queued / sending", data?.stats?.queued ?? 0],
              ["Failed / bounced", data?.stats?.failed ?? 0], ["Replies received", data?.stats?.received ?? 0],
              ["Jobs pending", `${data?.jobs?.pending ?? 0}${data?.jobs?.next_run ? ` (next ${timeAgo(data.jobs.next_run)})` : ""}`],
              ["Jobs failed", data?.jobs?.failed ?? 0],
              ["Scheduler", env.cronSecret() ? "Supabase Cron → /api/cron/tick every minute" : "CRON_SECRET not set"],
              ["AI model", env.geminiKey() ? `Gemini · ${env.geminiModel()}` : "GEMINI_API_KEY missing"],
            ]} />
          </div>
        </Card>
        <Card>
          <CardHeader icon={<IconTile size="sm" tone="lavender"><SlidersHorizontal className="h-4 w-4" /></IconTile>} title="Reminders & negotiation" />
          {data?.settings ? <SettingsForm initial={data.settings} /> : <div className="px-4 py-3 text-xs text-ink-faint">Unavailable</div>}
        </Card>
        <Card>
          <CardHeader icon={<IconTile size="sm" tone="butter"><ShieldOff className="h-4 w-4" /></IconTile>} title="Do-not-contact" description="Creators who asked not to be emailed. Enforced across every future campaign." />
          {data?.dnc?.length ? (
            <Table><thead><tr><Th>Email</Th><Th>Since</Th></tr></thead>
              <tbody>{data.dnc.map((d: any) => <tr key={d.id}><Td className="font-mono text-xs">{d.email_normalized}</Td><Td className="text-xs text-ink-soft">{dateTime(d.created_at)}</Td></tr>)}</tbody></Table>
          ) : <div className="px-4 py-6 text-center text-xs text-ink-faint">Nobody has opted out.</div>}
        </Card>
      </div>
      <Card className="mt-6">
        <CardHeader icon={<IconTile size="sm" tone="mint"><ListChecks className="h-4 w-4" /></IconTile>} title="Activity log" description="The 15 most recent audited actions." />
        <Table><thead><tr><Th>When</Th><Th>Action</Th><Th>Actor</Th><Th>Details</Th></tr></thead>
          <tbody>{(data?.logs ?? []).map((l: any) => (
            <tr key={l.id}><Td className="whitespace-nowrap text-xs text-ink-soft">{dateTime(l.created_at)}</Td><Td className="text-xs">{ACTION_LABELS[l.action] ?? l.action}</Td>
              <Td className="text-xs text-ink-soft">{l.actor}</Td><Td className="max-w-md truncate font-mono text-2xs text-ink-faint">{JSON.stringify(l.details)}</Td></tr>
          ))}</tbody></Table>
      </Card>
    </>
  );
}

async function safeMailboxStatus(): Promise<{ ok: boolean; error?: string }> {
  try {
    const { mailbox } = await import("@/lib/email/mailbox");
    await mailbox.verify();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
