-- Private bucket for uploaded workbooks (Supabase only; skipped on plain Postgres).
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('workbooks', 'workbooks', false) on conflict (id) do nothing;
  end if;
end $$;
