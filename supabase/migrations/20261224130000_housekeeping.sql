-- 1. Newest five snapshots per board stay, whatever their age; before, a board
--    that was off for 30 days lost its last one and the app showed it empty.
-- 2. Day events (only used to recognise a repeat) go after 90 days.
-- 3. pg_cron's own log goes after 7 days (one job runs every minute).
-- 4. Handles whose hold is over go.
-- 5. device_day_states leaves the realtime publication: no client listens to
--    it, and each upload rewrites 168 rows.
-- 6. Two indexes no query needs.
-- Way back: Docs/ops/server-changes-2026-12-24.md.

begin;

create or replace function public.purge_aged_runtime_snapshots()
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.device_runtime_snapshots snapshots
  using (
    select id, row_number() over (
      partition by device_id
      order by greatest(created_at, generated_at) desc, revision desc
    ) as place
    from public.device_runtime_snapshots
  ) ranked
  where ranked.id = snapshots.id and ranked.place > 5;
end; $$;

create or replace function public.purge_old_logs()
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.device_day_events events
  where events.created_at < now() - interval '90 days'
    -- next_device_history_era must still see every number a board has used.
    and exists (
      select 1 from public.device_day_states states
      where states.device_id = events.device_id and states.history_era >= events.history_era
    );
  delete from public.held_handles where held_until < now();
  if to_regclass('cron.job_run_details') is not null then
    delete from cron.job_run_details where end_time < now() - interval '7 days';
  end if;
end; $$;
revoke all on function public.purge_old_logs() from public, anon, authenticated;

do $$ begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed; addone-purge-old-logs was not scheduled.';
  else
    perform cron.schedule('addone-purge-old-logs', '50 2 * * *', 'select public.purge_old_logs()');
  end if;
end $$;

do $$ begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'device_day_states') then
    alter publication supabase_realtime drop table public.device_day_states;
  end if;
end $$;

drop index if exists public.device_day_states_device_era_date_idx; -- same columns as the primary key
drop index if exists public.device_day_events_device_date_idx;

commit;
