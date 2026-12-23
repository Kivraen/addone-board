-- One board's stored commands are bounded over 24 hours, replaced (cancelled)
-- ones included.
--
-- Fails if: an owner who repeats one request with a large payload can store
-- more than 1 MB a day (before 20261222200400), any kind of command gets
-- around that, normal use is refused, or a full day blocks removing the board
-- or changing its Wi-Fi.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

insert into auth.users (id, email) values ('89000000-0000-4000-8000-000000000001', 'test-day-limit@example.invalid');

select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.register_factory_device('AO_TESTDAYLIMIT', 'test-day-limit-token-1');
select public.claim_device_for_user('89000000-0000-4000-8000-000000000001', 'AO_TESTDAYLIMIT');
select id as dev from public.devices where hardware_uid = 'AO_TESTDAYLIMIT' \gset

select
  set_config('request.jwt.claim.sub', '89000000-0000-4000-8000-000000000001', true),
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"89000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

create function pg_temp.send(p_device uuid, p_times integer, p_kind public.device_command_kind, p_payload jsonb)
returns text language plpgsql as $$
declare
  sent integer := 0;
begin
  while sent < p_times loop
    begin
      perform public.queue_device_command(p_device, p_kind, p_payload, null);
    exception when others then
      return sent || ' ' || sqlerrm;
    end;
    sent := sent + 1;
  end loop;
  return 'ok';
end;
$$;

select pg_temp.assert(pg_temp.send(:'dev', 300, 'apply_device_settings', '{"brightness":20,"name":"Read"}') = 'ok', 'normal settings changes were refused');
select pg_temp.send(:'dev', 300, 'request_runtime_snapshot', jsonb_build_object('x', repeat('x', 11000))) as big \gset
select pg_temp.assert(
  :'big' like '%Try again tomorrow.',
  'large replaced commands were stored without a limit: ' || :'big'
);

reset role;
select pg_temp.assert(
  (select sum(octet_length(payload::text)) from public.device_commands where device_id = :'dev') <= 1000000,
  'more than 1 MB of commands was stored for one board'
);

set local role authenticated;
select pg_temp.assert(
  (select kind from public.queue_device_command(:'dev', 'factory_reset', '{}'::jsonb, null)) = 'factory_reset',
  'a full day blocked the factory reset'
);
select pg_temp.assert(
  (select kind from public.queue_device_command(:'dev', 'enter_wifi_recovery', '{}'::jsonb, null)) = 'enter_wifi_recovery',
  'a full day blocked changing the Wi-Fi'
);

-- A reset and a Wi-Fi change stay possible, but can't be used to fill the database.
select pg_temp.assert(pg_temp.send(:'dev', 1, 'factory_reset', jsonb_build_object('x', repeat('x', 11000))) = '0 Device command payload is too large.', 'a large factory reset was stored');
select pg_temp.assert(pg_temp.send(:'dev', 1, 'enter_wifi_recovery', jsonb_build_object('x', repeat('x', 11000))) = '0 Device command payload is too large.', 'a large Wi-Fi request was stored');
select pg_temp.assert(pg_temp.send(:'dev', 400, 'factory_reset', '{}') = '49 Too many commands were sent to this board today. Try again tomorrow.', 'repeated factory resets were stored without a limit');
select pg_temp.assert(pg_temp.send(:'dev', 400, 'enter_wifi_recovery', '{}') = '49 Too many commands were sent to this board today. Try again tomorrow.', 'repeated Wi-Fi requests were stored without a limit');
reset role;

-- Every kind of command, repeated with a large payload, on a fresh board.
select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.register_factory_device('AO_TESTDAYLIMIT2', 'test-day-limit-token-2');
select public.claim_device_for_user('89000000-0000-4000-8000-000000000001', 'AO_TESTDAYLIMIT2');
select id as dev2 from public.devices where hardware_uid = 'AO_TESTDAYLIMIT2' \gset
select
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"89000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select kinds.kind, pg_temp.send(:'dev2', 200, kinds.kind, jsonb_build_object('local_date', '2026-01-01', 'x', repeat('x', 11000)))
from unnest(enum_range(null::public.device_command_kind)) as kinds(kind);
reset role;
select pg_temp.assert(
  (select sum(octet_length(payload::text)) from public.device_commands where device_id = :'dev2') between 900000 and 1100000,
  'one kind of command gets around the daily limit'
);

-- Written straight into the table, with every free column full.
select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.register_factory_device('AO_TESTDAYLIMIT3', 'test-day-limit-token-3');
select public.claim_device_for_user('89000000-0000-4000-8000-000000000001', 'AO_TESTDAYLIMIT3');
select id as dev3 from public.devices where hardware_uid = 'AO_TESTDAYLIMIT3' \gset
select
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"89000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

create function pg_temp.insert_rows(p_device uuid, p_times integer)
returns text language plpgsql as $$
declare
  stored integer := 0;
begin
  while stored < p_times loop
    begin
      insert into public.device_commands (device_id, kind, payload, status, last_error, request_key, applied_at)
      values (p_device, 'set_day_state', '{}', 'cancelled', repeat('e', 500), rpad(stored::text, 300, 'k'), now());
    exception when others then
      return stored || ' ' || sqlerrm;
    end;
    stored := stored + 1;
  end loop;
  return 'ok';
end;
$$;

select pg_temp.assert(
  pg_temp.insert_rows(:'dev3', 1) = 'ok',
  'a direct insert was refused'
);
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'dev3' and status = 'queued' and last_error is null and applied_at is null) = 1,
  'a client could set the status, error text or times of a command'
);

-- A day already full of small commands.
select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into public.device_commands (device_id, kind, payload, status, request_key)
select :'dev3', 'set_day_state', '{}', 'cancelled', 'small-' || n from generate_series(1, 990) n;
select
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"89000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select pg_temp.assert(
  pg_temp.send(:'dev3', 1500, 'request_runtime_snapshot', '{}') like '% Too many commands were sent to this board today. Try again tomorrow.',
  'small commands have no daily limit'
);
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'dev3') = 1000,
  'more than 1,000 commands were stored for one board'
);

-- The request key counts towards the 1 MB.
select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.register_factory_device('AO_TESTDAYLIMIT4', 'test-day-limit-token-4');
select public.claim_device_for_user('89000000-0000-4000-8000-000000000001', 'AO_TESTDAYLIMIT4');
select id as dev4 from public.devices where hardware_uid = 'AO_TESTDAYLIMIT4' \gset
insert into public.device_commands (device_id, kind, payload, status, request_key)
select :'dev4', 'set_day_state', jsonb_build_object('x', repeat('x', 800)), 'cancelled', rpad('key-' || n, 300, chr(8364)) from generate_series(1, 600) n;
select
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"89000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select pg_temp.assert(
  pg_temp.send(:'dev4', 1, 'request_runtime_snapshot', '{}') = '0 Too many commands were sent to this board today. Try again tomorrow.',
  'long request keys are not counted'
);
reset role;

rollback;
