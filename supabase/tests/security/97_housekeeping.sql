-- Nightly housekeeping (20261224130000).
--
-- Fails if: a board that was off for more than 30 days loses its last snapshot;
-- more than five stay; old day events, old job log rows or handles whose hold is
-- over stay; a day event goes that still holds the newest number of a board;
-- signed-in or signed-out callers can run the cleaning; day states are published.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

insert into auth.users (id, email, aud, role)
values ('97000000-0000-4000-8000-00000000000a', 't97-a@example.test', 'authenticated', 'authenticated');
select id as dev_1 from public.register_factory_device('AO_T97_0001', 't97-token-1') \gset
select id as dev_2 from public.register_factory_device('AO_T97_0002', 't97-token-2') \gset
select public.claim_device_for_user('97000000-0000-4000-8000-00000000000a', 'AO_T97_0001') is not null as claimed \gset
select public.claim_device_for_user('97000000-0000-4000-8000-00000000000a', 'AO_T97_0002') is not null as claimed \gset

-- Seven uploads of board 1, all from 40 days ago, through the real function.
set local role anon;
do $$ begin
  for i in 1..7 loop
    perform public.upload_device_runtime_snapshot(
      p_hardware_uid => 'AO_T97_0001', p_device_auth_token => 't97-token-1', p_revision => i,
      p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
      p_board_days => (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
      p_generated_at => now() - interval '40 days' + i * interval '1 minute');
  end loop;
end $$;
reset role;
update public.device_runtime_snapshots set created_at = generated_at where device_id = :'dev_1';
select max(revision) as newest from public.device_runtime_snapshots where device_id = :'dev_1' \gset

select public.purge_aged_runtime_snapshots() is null as purged \gset
select pg_temp.assert(
  (select max(revision) from public.device_runtime_snapshots where device_id = :'dev_1') = :newest,
  'a board that was off for 40 days lost its last snapshot, so the app shows it empty');
select pg_temp.assert(
  (select count(*) from public.device_runtime_snapshots where device_id = :'dev_1') <= 5, 'more than five snapshots stay');

-- Board 1 has day states of era 1. Era 2 of board 2 is known from its event only.
delete from public.device_day_states where device_id in (:'dev_1', :'dev_2');
delete from public.device_day_events where device_id in (:'dev_1', :'dev_2');
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select :'dev_1'::uuid, 1, current_date, true, now(), 'device';
insert into public.device_day_events (device_id, history_era, local_date, desired_state, source, device_event_id, effective_at, created_at) values
  (:'dev_1', 1, current_date - 100, true, 'device', 't97-old', now(), now() - interval '91 days'),
  (:'dev_1', 1, current_date - 80, true, 'device', 't97-new', now(), now() - interval '80 days'),
  (:'dev_2', 2, current_date - 100, true, 'device', 't97-only', now(), now() - interval '91 days');
-- A trigger wrote a state for each event; without one the event is the only trace.
delete from public.device_day_states where device_id = :'dev_2';
insert into public.held_handles (handle, held_until) values ('t97_over', now() - interval '1 day'), ('t97_held', now() + interval '1 day');
select to_regclass('cron.job_run_details') is not null as has_cron \gset
\if :has_cron
insert into cron.job_run_details (jobid, runid, command, status, start_time, end_time) values
  (1, 970001, 't97 old', 'succeeded', now() - interval '8 days', now() - interval '8 days'),
  (1, 970002, 't97 new', 'succeeded', now() - interval '6 days', now() - interval '6 days');
\endif

select public.purge_old_logs() is null as purged \gset
select pg_temp.assert(
  (select array_agg(device_event_id order by device_event_id) from public.device_day_events where device_event_id like 't97-%') = array['t97-new', 't97-only'],
  'the wrong day events went');
select pg_temp.assert(
  (select array_agg(handle) from public.held_handles where handle like 't97%') = array['t97_held'], 'the wrong handles went');
\if :has_cron
select pg_temp.assert(
  (select array_agg(command) from cron.job_run_details where command like 't97%') = array['t97 new'], 'the wrong job log rows went');
select pg_temp.assert((select count(*) from cron.job where jobname = 'addone-purge-old-logs' and active) = 1, 'the job is not scheduled');
\endif

select pg_temp.assert(
  not has_function_privilege('anon', 'public.purge_old_logs()', 'execute')
  and not has_function_privilege('authenticated', 'public.purge_old_logs()', 'execute')
  and not has_function_privilege('authenticated', 'public.purge_aged_runtime_snapshots()', 'execute'),
  'a client can run the cleaning');
select pg_temp.assert(
  not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'device_day_states'),
  'day states are still published');

rollback;
