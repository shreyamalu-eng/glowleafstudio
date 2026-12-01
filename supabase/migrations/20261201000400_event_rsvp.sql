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
