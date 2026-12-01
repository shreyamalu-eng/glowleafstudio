import { ButtonLink, Card, CardHeader, KV, Notice, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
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
    const [acct] = await sql()`select email, status, scopes, history_id, watch_expiration, watch_status, last_sync_at, last_sync_error, last_push_at, updated_at
      from email_accounts where provider = 'gmail' and status <> 'DISCONNECTED' order by updated_at desc limit 1`;
    const [settings] = await sql()`select * from app_settings where id = 1`;
    const dnc = await sql()`select * from do_not_contact order by created_at desc limit 100`;
    const logs = await sql()`select * from audit_logs order by created_at desc limit 50`;
    const [jobs] = await sql()`select count(*) filter (where status = 'PENDING')::int as pending, count(*) filter (where status = 'FAILED')::int as failed,
      count(*) filter (where status = 'RUNNING')::int as running, min(run_at) filter (where status = 'PENDING') as next_run from scheduled_jobs`;
    const [mail] = await sql()`select count(*) filter (where direction = 'OUTBOUND' and status = 'ACCEPTED')::int as sent,
      count(*) filter (where direction = 'OUTBOUND' and status in ('QUEUED','SENDING'))::int as queued,
      count(*) filter (where direction = 'OUTBOUND' and status in ('FAILED','BOUNCED'))::int as failed,
      count(*) filter (where direction = 'INBOUND')::int as received from email_messages`;
    return { acct, settings, dnc, logs, jobs, mail };
  }, null as any);

  const pubsub = Boolean(env.pubsubTopic());
  const oauthReady = Boolean(env.googleClientId() && env.googleClientSecret());
  const passcode = Boolean(process.env.ADMIN_PASSCODE);
  return (
    <>
      <PageHeader title="Settings" description="Sender mailbox, background processing and negotiation rules." />
      <SetupNotice error={error} />
      {q.gmail === "connected" && <div className="mb-4"><Notice tone="good" title="Gmail connected">The agent will send from and read replies in this mailbox.</Notice></div>}
      {q.gmail === "error" && <div className="mb-4"><Notice tone="error" title="Gmail connection failed">{q.reason}</Notice></div>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Gmail connection" description="All creator emails are sent from, and replies read in, this one authenticated mailbox."
            action={oauthReady ? (passcode ? (
              <form action="/api/gmail/oauth/start" method="get" className="flex gap-1.5">
                <input name="passcode" type="password" placeholder="Admin passcode" className="h-7 w-32 rounded-md border border-line px-2 text-xs" />
                <button className="h-7 rounded-md bg-forest px-2.5 text-xs font-medium text-white">{data?.acct ? "Reconnect" : "Connect Gmail"}</button>
              </form>) : <ButtonLink href="/api/gmail/oauth/start" size="sm" prefetch={false}>{data?.acct ? "Reconnect" : "Connect Gmail"}</ButtonLink>) : null} />
          <div className="px-4 py-3">
            {!oauthReady && <div className="mb-3"><Notice tone="warn">GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set. See README → Google Cloud.</Notice></div>}
            {data?.acct ? (
              <KV items={[
                ["Sender identity", <span key="e" className="font-mono">{data.acct.email}</span>],
                ["Reply addresses", <span key="r" className="font-mono text-xs">{data.acct.email.replace("@", "+<invite-token>@")}</span>],
                ["OAuth status", <StatusBadge key="s" status={data.acct.status} />],
                ["Scopes", <span key="sc" className="text-xs">{String(data.acct.scopes ?? "").split(" ").filter((x: string) => x.includes("gmail")).map((x: string) => x.split("/").pop()).join(", ")}</span>],
                ["Last inbox sync", <span key="ls">{timeAgo(data.acct.last_sync_at)}{data.acct.last_sync_error && <span className="block text-2xs text-red-700">{data.acct.last_sync_error}</span>}</span>],
                ["History checkpoint", <span key="h" className="font-mono text-xs">{data.acct.history_id ?? "—"}</span>],
                ["Push (Pub/Sub)", pubsub ? <span key="p">{data.acct.watch_status ?? "pending"} · renews before {dateTime(data.acct.watch_expiration)} · last push {timeAgo(data.acct.last_push_at)}</span> : "Not configured — polling every minute"],
              ]} />
            ) : <p className="text-[13px] text-ink-soft">No mailbox connected. Campaigns cannot launch until one is connected.</p>}
          </div>
        </Card>
        <Card>
          <CardHeader title="Email processing" action={<SyncButton />} />
          <div className="px-4 py-3">
            <KV items={[
              ["Emails sent", data?.mail?.sent ?? 0], ["Queued / sending", data?.mail?.queued ?? 0], ["Failed / bounced", data?.mail?.failed ?? 0],
              ["Replies received", data?.mail?.received ?? 0],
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
