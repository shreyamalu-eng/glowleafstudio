-- Glowleaf Studio: one-shot Supabase setup. Paste into Supabase → SQL Editor → Run (or call POST /api/admin/setup).
-- Safe to re-run.

-- ===== supabase/migrations/20261201000000_init.sql =====
-- Glowleaf Creator Desk — core schema
-- Fees are numeric(12,2). Business-rule invariants are enforced here as well as in application code.

create extension if not exists pgcrypto;

-- ---------- enums ----------
do $$ begin
  create type invitation_status as enum (
    'READY','CONTACTED','NEGOTIATING','AWAITING_RESPONSE','CLARIFICATION',
    'CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED');
exception when duplicate_object then null; end $$;

do $$ begin
  create type campaign_status as enum ('VALIDATION_FAILED','READY','ACTIVE','FINALIZING','COMPLETED','CANCELLED');
exception when duplicate_object then null; end $$;

do $$ begin
  create type message_status as enum ('QUEUED','SENDING','ACCEPTED','FAILED','BOUNCED','CANCELLED','RECEIVED','PROCESSED','IGNORED');
exception when duplicate_object then null; end $$;

do $$ begin
  create type job_status as enum ('PENDING','RUNNING','DONE','FAILED','CANCELLED');
exception when duplicate_object then null; end $$;

-- ---------- helpers ----------
create or replace function set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ---------- profiles ----------
create table if not exists profiles (
  id uuid primary key,               -- = auth.users.id when Supabase Auth is used
  email text unique,
  full_name text,
  role text not null default 'manager',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- settings (singleton) ----------
create table if not exists app_settings (
  id int primary key default 1 check (id = 1),
  reminder_after_minutes int not null default 30 check (reminder_after_minutes between 1 and 1440),
  cutoff_minutes int not null default 120 check (cutoff_minutes between 5 and 10080),
  max_questions_answered int not null default 2 check (max_questions_answered between 0 and 5),
  max_inbound_turns int not null default 8 check (max_inbound_turns between 2 and 30),
  send_holding_reply_on_escalation boolean not null default true,
  sender_display_name text not null default 'Glowleaf Partnerships',
  updated_at timestamptz not null default now()
);
insert into app_settings (id) values (1) on conflict do nothing;

-- ---------- campaigns ----------
create table if not exists campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  status campaign_status not null default 'READY',
  workbook_filename text,
  workbook_path text,                -- private Supabase Storage object path
  workbook_sha256 text,
  validation jsonb not null default '{}'::jsonb,
  created_by uuid references profiles(id) on delete set null,
  reminder_after_minutes int not null default 30,
  cutoff_minutes int not null default 120,
  launched_at timestamptz,
  cutoff_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists campaigns_status_idx on campaigns(status);
create index if not exists campaigns_created_idx on campaigns(created_at desc);

-- ---------- creators (roster rows per uploaded campaign) ----------
create table if not exists creators (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references campaigns(id) on delete cascade,
  creator_ref text not null,
  name text not null,
  email text not null,
  email_normalized text generated always as (lower(trim(email))) stored,
  niche text,
  standard_fee numeric(12,2) not null check (standard_fee > 0),
  max_fee numeric(12,2) not null,
  created_at timestamptz not null default now(),
  constraint creators_fee_order check (max_fee >= standard_fee),
  constraint creators_unique_ref unique (campaign_id, creator_ref)
);
create index if not exists creators_email_idx on creators(email_normalized);

-- ---------- invitations ----------
create table if not exists invitations (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references campaigns(id) on delete cascade,
  creator_id uuid not null references creators(id) on delete restrict,
  invite_code text not null,
  sort_order int not null default 0,
  campaign_name text not null,
  product text,
  deliverables text not null,
  posting_deadline date not null,
  manager_email text not null,
  status invitation_status not null default 'READY',
  standard_fee numeric(12,2) not null,
  max_fee numeric(12,2) not null,
  current_offer numeric(12,2),
  agreed_fee numeric(12,2),
  max_counter_sent boolean not null default false,
  negotiation_attempts int not null default 0,
  clarification_count int not null default 0,
  question_count int not null default 0,
  reminder_count int not null default 0,
  inbound_count int not null default 0,
  subject text,
  -- per-invitation reply address token: replies go to <sender>+<reply_token>@<domain>
  reply_token text not null default substr(replace(gen_random_uuid()::text, '-', ''), 1, 16),
  root_rfc_message_id text,
  last_rfc_message_id text,
  contacted_at timestamptz,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  terminal_at timestamptz,
  outcome_reason text,
  next_action text,
  next_action_at timestamptz,
  lease_until timestamptz,
  lease_token uuid,
  version int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint invitations_unique_code unique (campaign_id, invite_code),
  constraint invitations_fee_order check (max_fee >= standard_fee and standard_fee > 0),
  -- hard commercial caps, enforced by the database itself
  constraint invitations_offer_cap check (current_offer is null or (current_offer > 0 and current_offer <= max_fee)),
  constraint invitations_agreed_cap check (agreed_fee is null or (agreed_fee > 0 and agreed_fee <= max_fee)),
  constraint invitations_confirmed_has_fee check (status <> 'CONFIRMED' or agreed_fee is not null),
  constraint invitations_single_clarification check (clarification_count <= 1)
);
create unique index if not exists invitations_reply_token_uidx on invitations(reply_token);
create index if not exists invitations_campaign_idx on invitations(campaign_id);
create index if not exists invitations_status_idx on invitations(status);
create index if not exists invitations_code_idx on invitations(invite_code);

-- Deterministic state machine. The LLM never writes statuses; application code does, and this trigger rejects
-- any transition outside the allowed graph.
create or replace function invitation_transition_allowed(old_s invitation_status, new_s invitation_status)
returns boolean language sql immutable as $$
  select old_s = new_s or case old_s
    when 'READY' then new_s in ('CONTACTED','DECLINED','ESCALATED','NO_RESPONSE')
    when 'CONTACTED' then new_s in ('NEGOTIATING','AWAITING_RESPONSE','CLARIFICATION','CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED')
    when 'NEGOTIATING' then new_s in ('AWAITING_RESPONSE','CLARIFICATION','CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED')
    when 'AWAITING_RESPONSE' then new_s in ('NEGOTIATING','CLARIFICATION','CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED')
    when 'CLARIFICATION' then new_s in ('NEGOTIATING','AWAITING_RESPONSE','CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED')
    -- an escalation is resolved by a human decision only
    when 'ESCALATED' then new_s in ('AWAITING_RESPONSE','DECLINED')
    else false  -- CONFIRMED, DECLINED, NO_RESPONSE are final
  end
$$;

create or replace function enforce_invitation_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if not invitation_transition_allowed(old.status, new.status) then
      raise exception 'Illegal invitation transition % -> % for %', old.status, new.status, old.invite_code
        using errcode = 'check_violation';
    end if;
    if old.max_counter_sent and not new.max_counter_sent then
      raise exception 'max_counter_sent cannot be reset' using errcode = 'check_violation';
    end if;
    if new.status <> old.status and new.status in ('CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED') then
      new.terminal_at = coalesce(new.terminal_at, now());
    elsif new.status <> old.status then
      new.terminal_at = null;
    end if;
    new.version = old.version + 1;
  end if;
  new.updated_at = now();
  return new;
end $$;
drop trigger if exists invitations_rules on invitations;
create trigger invitations_rules before update on invitations for each row execute function enforce_invitation_rules();

-- ---------- mail provider state (Resend; API key lives only in server env) ----------
create table if not exists mail_state (
  id int primary key default 1 check (id = 1),
  last_poll_at timestamptz,
  last_poll_error text,
  last_webhook_at timestamptz,
  webhook_events int not null default 0,
  poll_lease_until timestamptz,
  updated_at timestamptz not null default now()
);
insert into mail_state (id) values (1) on conflict do nothing;

-- ---------- email messages ----------
create table if not exists email_messages (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references campaigns(id) on delete cascade,
  invitation_id uuid references invitations(id) on delete cascade,
  direction text not null check (direction in ('OUTBOUND','INBOUND')),
  kind text not null,
  status message_status not null,
  from_email text,
  to_emails text[] not null default '{}',
  subject text not null default '',
  body_text text not null default '',
  body_clean text,
  body_hash text,
  provider_message_id text unique,      -- Resend email id (sent or received)
  rfc_message_id text,
  in_reply_to text,
  references_header text,
  idempotency_key text unique,
  allow_after_terminal boolean not null default false,
  classification jsonb,
  delivery_status text,                 -- last Resend delivery event (delivered, bounced, ...)
  error text,
  attempts int not null default 0,
  sent_at timestamptz,
  received_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_messages_inv_idx on email_messages(invitation_id, created_at);
create index if not exists email_messages_rfc_idx on email_messages(rfc_message_id);
create index if not exists email_messages_status_idx on email_messages(status);
drop trigger if exists email_messages_updated on email_messages;
create trigger email_messages_updated before update on email_messages for each row execute function set_updated_at();

-- ---------- negotiation events ----------
create table if not exists negotiation_events (
  id uuid primary key default gen_random_uuid(),
  invitation_id uuid not null references invitations(id) on delete cascade,
  inbound_message_id uuid references email_messages(id) on delete set null,
  event_type text not null,
  from_status invitation_status,
  to_status invitation_status,
  fee numeric(12,2),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists negotiation_events_inv_idx on negotiation_events(invitation_id, created_at);

-- ---------- escalations ----------
create table if not exists escalations (
  id uuid primary key default gen_random_uuid(),
  invitation_id uuid not null references invitations(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  inbound_message_id uuid references email_messages(id) on delete set null,
  reason text not null,
  category text not null,
  creator_message text,
  ai_interpretation jsonb,
  decision_required text not null,
  status text not null default 'OPEN' check (status in ('OPEN','RESOLVED')),
  email_message_id uuid references email_messages(id) on delete set null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index if not exists escalations_one_open on escalations(invitation_id) where status = 'OPEN';
create index if not exists escalations_status_idx on escalations(status, created_at desc);

create table if not exists manager_decisions (
  id uuid primary key default gen_random_uuid(),
  escalation_id uuid not null references escalations(id) on delete cascade,
  decision text not null check (decision in ('APPROVE_TERMS','REJECT_TERMS_CONTINUE','CLOSE_DECLINED','HANDLED_OFFLINE')),
  notes text,
  decided_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists manager_decisions_esc_idx on manager_decisions(escalation_id);

-- ---------- persistent job queue ----------
create table if not exists scheduled_jobs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null,
  campaign_id uuid references campaigns(id) on delete cascade,
  invitation_id uuid references invitations(id) on delete cascade,
  message_id uuid references email_messages(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  run_at timestamptz not null default now(),
  status job_status not null default 'PENDING',
  attempts int not null default 0,
  max_attempts int not null default 6,
  last_error text,
  dedupe_key text unique,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists scheduled_jobs_due_idx on scheduled_jobs(status, run_at);
create index if not exists scheduled_jobs_inv_idx on scheduled_jobs(invitation_id, status);
drop trigger if exists scheduled_jobs_updated on scheduled_jobs;
create trigger scheduled_jobs_updated before update on scheduled_jobs for each row execute function set_updated_at();

-- ---------- do not contact ----------
create table if not exists do_not_contact (
  id uuid primary key default gen_random_uuid(),
  email_normalized text not null unique check (email_normalized = lower(trim(email_normalized))),
  reason text,
  source_invitation_id uuid references invitations(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------- audit log ----------
create table if not exists audit_logs (
  id bigserial primary key,
  campaign_id uuid references campaigns(id) on delete cascade,
  invitation_id uuid references invitations(id) on delete cascade,
  actor text not null default 'system',
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on audit_logs(created_at desc);
create index if not exists audit_logs_campaign_idx on audit_logs(campaign_id, created_at desc);

-- ---------- campaign summaries (exactly once) ----------
create table if not exists campaign_summaries (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null unique references campaigns(id) on delete cascade,
  idempotency_key text not null unique,
  recipients text[] not null,
  body text not null,
  email_message_id uuid references email_messages(id) on delete set null,
  created_at timestamptz not null default now()
);

drop trigger if exists campaigns_updated on campaigns;
create trigger campaigns_updated before update on campaigns for each row execute function set_updated_at();
drop trigger if exists profiles_updated on profiles;
create trigger profiles_updated before update on profiles for each row execute function set_updated_at();

-- ---------- Row Level Security ----------
-- The workflow engine connects with the service/database role (bypasses RLS). Browser clients using the anon key
-- may only read operational tables when signed in; OAuth tokens are never readable through the API.
do $$
declare t text;
begin
  foreach t in array array['profiles','app_settings','campaigns','creators','invitations','email_messages',
    'negotiation_events','escalations','manager_decisions','scheduled_jobs','do_not_contact','mail_state',
    'audit_logs','campaign_summaries'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

do $$
declare t text;
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    foreach t in array array['campaigns','creators','invitations','email_messages','negotiation_events',
      'escalations','manager_decisions','do_not_contact','audit_logs','campaign_summaries','app_settings'] loop
      execute format('drop policy if exists %I on %I', t || '_read_authenticated', t);
      execute format('create policy %I on %I for select to authenticated using (true)', t || '_read_authenticated', t);
    end loop;
    execute 'drop policy if exists profiles_self on profiles';
    execute 'create policy profiles_self on profiles for all to authenticated using (id = auth.uid()) with check (id = auth.uid())';
    -- mail_state and scheduled_jobs: no policies => no anon/authenticated access at all
    execute 'revoke all on mail_state from anon, authenticated';
  end if;
end $$;

-- ===== supabase/migrations/20261201000100_cron.sql =====
-- Supabase Cron: drive the workflow engine every minute, independent of any browser or developer machine.
-- Requires the pg_cron and pg_net extensions (enable them in Supabase: Database -> Extensions).
-- Before running, store two secrets in Supabase Vault (SQL editor):
--   select vault.create_secret('https://YOUR-APP.vercel.app', 'app_url');
--   select vault.create_secret('YOUR_CRON_SECRET', 'cron_secret');
-- This migration is skipped automatically on plain Postgres (local tests).

do $outer$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron')
     or not exists (select 1 from pg_available_extensions where name = 'pg_net') then
    raise notice 'pg_cron/pg_net not available - skipping cron schedule (local Postgres).';
    return;
  end if;

  create extension if not exists pg_cron;
  create extension if not exists pg_net;

  perform cron.unschedule(jobid) from cron.job where jobname = 'glowleaf-engine-tick';

  perform cron.schedule(
    'glowleaf-engine-tick',
    '* * * * *',
    $cron$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'app_url') || '/api/cron/tick',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
        body := '{"source":"supabase-cron"}'::jsonb,
        timeout_milliseconds := 55000
      );
    $cron$
  );
end
$outer$;

-- ===== supabase/migrations/20261201000200_storage.sql =====
-- Private bucket for uploaded workbooks (Supabase only; skipped on plain Postgres).
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('workbooks', 'workbooks', false) on conflict (id) do nothing;
  end if;
end $$;

-- ===== supabase/migrations/20261201000300_imap.sql =====
-- Mailbox (SMTP/IMAP) sync state: the IMAP UID checkpoint for the connected inbox.
create table if not exists mail_state (
  id int primary key default 1 check (id = 1),
  last_poll_at timestamptz,
  last_poll_error text,
  last_webhook_at timestamptz,
  webhook_events int not null default 0,
  poll_lease_until timestamptz,
  updated_at timestamptz not null default now()
);
insert into mail_state (id) values (1) on conflict do nothing;
alter table mail_state add column if not exists imap_uidvalidity text;
alter table mail_state add column if not exists imap_last_uid bigint;
alter table mail_state enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on mail_state from anon, authenticated';
  end if;
end $$;

-- ===== supabase/migrations/20261201000400_event_rsvp.sql =====
-- Event RSVP campaigns (Guests + Event workbooks): no fees, VIP guests, venue capacity, per-campaign timings.
alter table campaigns add column if not exists kind text not null default 'CREATOR';
do $$ begin
  alter table campaigns add constraint campaigns_kind_check check (kind in ('CREATOR','EVENT'));
exception when duplicate_object then null; end $$;
alter table campaigns add column if not exists event_ref text;
alter table campaigns add column if not exists venue_capacity int;

alter table creators add column if not exists vip boolean not null default false;
alter table creators alter column standard_fee drop not null;
alter table creators alter column max_fee drop not null;
alter table creators drop constraint if exists creators_standard_fee_check;
alter table creators drop constraint if exists creators_fee_order;
do $$ begin
  alter table creators add constraint creators_fee_order check (
    (standard_fee is null and max_fee is null) or (standard_fee > 0 and max_fee >= standard_fee));
exception when duplicate_object then null; end $$;

alter table invitations add column if not exists vip boolean not null default false;
alter table invitations alter column standard_fee drop not null;
alter table invitations alter column max_fee drop not null;
alter table invitations drop constraint if exists invitations_fee_order;
alter table invitations drop constraint if exists invitations_confirmed_has_fee;
do $$ begin
  -- creator campaigns keep their fee invariants; event invitations carry no fees at all
  alter table invitations add constraint invitations_fee_order check (
    (standard_fee is null and max_fee is null and current_offer is null and agreed_fee is null)
    or (standard_fee > 0 and max_fee >= standard_fee));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table invitations add constraint invitations_confirmed_has_fee check (status <> 'CONFIRMED' or agreed_fee is not null or standard_fee is null);
exception when duplicate_object then null; end $$;
