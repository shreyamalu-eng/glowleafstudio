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
