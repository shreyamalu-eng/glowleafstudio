import { Card, CardHeader, KV, Notice, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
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
    const logs = await sql()`select * from audit_logs order by created_at desc limit 50`;
    const [jobs] = await sql()`select count(*) filter (where status = 'PENDING')::int as pending, count(*) filter (where status = 'FAILED')::int as failed,
      count(*) filter (where status = 'RUNNING')::int as running, min(run_at) filter (where status = 'PENDING') as next_run from scheduled_jobs`;
    const [stats] = await sql()`select count(*) filter (where direction = 'OUTBOUND' and status = 'ACCEPTED')::int as sent,
      count(*) filter (where direction = 'OUTBOUND' and delivery_status = 'delivered')::int as delivered,
      count(*) filter (where direction = 'OUTBOUND' and status in ('QUEUED','SENDING'))::int as queued,
      count(*) filter (where direction = 'OUTBOUND' and status in ('FAILED','BOUNCED'))::int as failed,
      count(*) filter (where direction = 'INBOUND')::int as received from email_messages`;
    return { mail, settings, dnc, logs, jobs, stats };
  }, null as any);
  const domain = await safeDomainStatus();

  return (
    <>
      <PageHeader title="Settings" description="Sender mailbox, background processing and negotiation rules." />
      <SetupNotice error={error} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Email (Resend)" description="Invitations are sent from this address; each invitation gets its own reply address on the same domain." />
          <div className="px-4 py-3">
            <KV items={[
              ["Sender identity", <span key="e" className="font-mono">{env.emailFrom() ?? "EMAIL_FROM not set"}</span>],
              ["Reply addresses", <span key="r" className="font-mono text-xs">{env.emailFrom() ? env.emailFrom()!.replace("@", "+<invite-token>@") : "—"}</span>],
              ["Domain status", domain.status ? <StatusBadge key="d" status={domain.status === "verified" ? "CONNECTED" : "REAUTH_REQUIRED"} /> : <span key="d" className="text-xs">{domain.error ?? "—"}</span>],
              ["Domain detail", <span key="dd" className="text-xs">{domain.status ? `${domain.name}: ${domain.status} · receiving ${domain.receiving ?? "?"}` : "—"}</span>],
              ["API key", env.resendKey() ? "Configured (server only)" : "RESEND_API_KEY missing"],
              ["Inbound webhook", <span key="w">{env.resendWebhookSecret() ? "Signature verification on" : "RESEND_WEBHOOK_SECRET missing (polling only)"} · last event {timeAgo(data?.mail?.last_webhook_at)} · {data?.mail?.webhook_events ?? 0} total</span>],
              ["Polling fallback", <span key="p">last poll {timeAgo(data?.mail?.last_poll_at)}{data?.mail?.last_poll_error && <span className="block text-2xs text-red-700">{data.mail.last_poll_error}</span>}</span>],
            ]} />
            {domain.status && domain.status !== "verified" && <div className="mt-3"><Notice tone="warn">Campaigns can&apos;t launch until the sender domain is verified. Add its DNS records (README → Resend).</Notice></div>}
          </div>
        </Card>
        <Card>
          <CardHeader title="Email processing" action={<SyncButton />} />
          <div className="px-4 py-3">
            <KV items={[
              ["Emails sent", data?.stats?.sent ?? 0], ["Delivered", data?.stats?.delivered ?? 0], ["Queued / sending", data?.stats?.queued ?? 0],
              ["Failed / bounced", data?.stats?.failed ?? 0], ["Replies received", data?.stats?.received ?? 0],
              ["Jobs pending", `${data?.jobs?.pending ?? 0}${data?.jobs?.next_run ? ` (next ${timeAgo(data.jobs.next_run)})` : ""}`],
              ["Jobs failed", data?.jobs?.failed ?? 0],
              ["Scheduler", env.cronSecret() ? "Supabase Cron → /api/cron/tick every minute" : "CRON_SECRET not set"],
              ["AI model", env.geminiKey() ? `Gemini · ${env.geminiModel()}` : "GEMINI_API_KEY missing"],
            ]} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Reminders & negotiation" />
          {data?.settings ? <SettingsForm initial={data.settings} /> : <div className="px-4 py-3 text-xs text-ink-faint">Unavailable</div>}
        </Card>
        <Card>
          <CardHeader title="Do-not-contact" description="Creators who asked not to be emailed. Enforced across every future campaign." />
          {data?.dnc?.length ? (
            <Table><thead><tr><Th>Email</Th><Th>Since</Th></tr></thead>
              <tbody>{data.dnc.map((d: any) => <tr key={d.id}><Td className="font-mono text-xs">{d.email_normalized}</Td><Td className="text-xs text-ink-soft">{dateTime(d.created_at)}</Td></tr>)}</tbody></Table>
          ) : <div className="px-4 py-6 text-center text-xs text-ink-faint">Nobody has opted out.</div>}
        </Card>
      </div>
      <Card className="mt-6">
        <CardHeader title="Activity log" description="Last 50 audited actions." />
        <Table><thead><tr><Th>When</Th><Th>Action</Th><Th>Actor</Th><Th>Details</Th></tr></thead>
          <tbody>{(data?.logs ?? []).map((l: any) => (
            <tr key={l.id}><Td className="whitespace-nowrap text-xs text-ink-soft">{dateTime(l.created_at)}</Td><Td className="text-xs">{ACTION_LABELS[l.action] ?? l.action}</Td>
              <Td className="text-xs text-ink-soft">{l.actor}</Td><Td className="max-w-md truncate font-mono text-2xs text-ink-faint">{JSON.stringify(l.details)}</Td></tr>
          ))}</tbody></Table>
      </Card>
    </>
  );
}

async function safeDomainStatus(): Promise<{ name?: string; status?: string; receiving?: string; error?: string }> {
  try {
    const { senderConfig, resend } = await import("@/lib/email/resend");
    const name = senderConfig().domain;
    const d = (await resend.listDomains()).data.find((x) => x.name.toLowerCase() === name);
    return d ? { name, status: d.status, receiving: d.capabilities?.receiving } : { error: `${name} is not added in Resend` };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
