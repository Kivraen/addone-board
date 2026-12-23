-- One board can't store days without end.
--
-- Fails if: a board that reports made-up old weeks after every history reset
-- can pass 40,000 stored days, more than 50 new histories a day are accepted,
-- or a normal upload after a reset is refused.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

insert into auth.users (id, email) values ('90000000-0000-4000-8000-000000000001', 'test-stored-days@example.invalid');
select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.register_factory_device('AO_TESTDAYS', 'test-stored-days-token');
select public.claim_device_for_user('90000000-0000-4000-8000-000000000001', 'AO_TESTDAYS');
select id as dev from public.devices where hardware_uid = 'AO_TESTDAYS' \gset
select
  set_config('request.jwt.claim.sub', '90000000-0000-4000-8000-000000000001', true),
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"90000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

create function pg_temp.upload(p_revision bigint, p_weeks_ago integer)
returns void language sql as $$
  select public.upload_device_runtime_snapshot(
    'AO_TESTDAYS', 'test-stored-days-token', p_revision,
    date_trunc('week', current_date)::date - 7 * p_weeks_ago, 0,
    (select jsonb_agg('[true,true,true,true,true,true,true]'::jsonb) from generate_series(1, 21)),
    '{"weekly_target":3}'::jsonb, p_generated_at => now());
$$;

create function pg_temp.new_habit(p_device uuid)
returns text language plpgsql as $$
begin
  perform public.reset_device_history_from_app(p_device, 'Read', null, 3, gen_random_uuid());
  update public.device_commands set status = 'cancelled' where device_id = p_device and status = 'queued';
  update public.devices set recovery_state = 'ready' where id = p_device;
  return 'ok';
exception when raise_exception then
  return sqlerrm;
end;
$$;

-- A normal day: a new habit, then the board reports.
select pg_temp.upload(1, 0);
select pg_temp.assert(pg_temp.new_habit(:'dev') = 'ok', 'a new habit was refused');
select pg_temp.upload(2, 0);

do $$
declare
  round integer;
  back integer;
  rev bigint := 10;
begin
  for round in 1..20 loop
    for back in 0..15 loop
      rev := rev + 1;
      perform pg_temp.upload(rev, back * 21);
    end loop;
    perform pg_temp.new_habit((select id from public.devices where hardware_uid = 'AO_TESTDAYS'));
  end loop;
  raise exception using errcode = 'P0002', message = 'SECURITY TEST FAILED: days were stored without a limit';
exception when raise_exception then
  if sqlerrm not like '%already stores too many days.' then
    raise;
  end if;
end;
$$;

-- The uploads above were undone with their block: only the new histories are left to try.
select pg_temp.new_habit(:'dev') from generate_series(1, 48);
select pg_temp.assert(pg_temp.new_habit(:'dev') = 'ok', 'the 50th new habit was refused');
select pg_temp.assert(pg_temp.new_habit(:'dev') like '%Try again tomorrow.', 'new histories have no daily limit');

rollback;
