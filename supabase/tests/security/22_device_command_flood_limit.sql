-- R2 addition (file 22). For a client (owner's direct insert, the app's
-- RPCs) a board can have at most 32 unfinished commands (queued or
-- delivered) requested in the last 24 hours, and at most 120 commands, not
-- counting cancelled ones, requested in one hour. factory_reset and
-- enter_wifi_recovery, and inserts not made for a client (service role,
-- account deletion), are never limited.
--
-- Fails if: a 33rd unfinished command or a 121st command in an hour is
-- accepted from a client; a finished command does not free its slot; one
-- board's commands limit another board; a client can back-date a command
-- past the hourly count; a factory reset, a Wi-Fi recovery or a system path
-- is blocked by a full queue; an old pile (over 24 hours) or cancelled
-- commands lock a board.

begin;

-- Shared helpers (copied into each R2 test). The board side is computed here
-- with pgcrypto directly, independent of the server's helpers.
create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.sign_in(p_user_id uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user_id::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user_id is null then 'anon' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user_id is null then '{"role":"anon"}' else json_build_object('sub', p_user_id, 'role', 'authenticated')::text end, true);
$$;

create function pg_temp.as_service()
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claims', '{"role":"service_role"}', true);
$$;

-- A board's proof key, from a seed.
create function pg_temp.k(p_seed text)
returns bytea language sql immutable as $$
  select extensions.digest(convert_to('r2-test-board:' || p_seed, 'UTF8'), 'sha256');
$$;

create function pg_temp.khex(p_seed text)
returns text language sql immutable as $$
  select encode(pg_temp.k(p_seed), 'hex');
$$;

create function pg_temp.uid(p_seed text)
returns text language sql immutable as $$
  select 'AK_' || upper(encode(substr(extensions.digest(convert_to('addone-uid-v1' || chr(10), 'UTF8') || pg_temp.k(p_seed), 'sha256'), 1, 12), 'hex'));
$$;

create function pg_temp.proof_k(p_key bytea, p_uid text, p_claim text, p_token text, p_epoch bigint)
returns text language sql immutable as $$
  select encode(extensions.hmac(convert_to(
    'addone-claim-v1' || chr(10) || p_uid || chr(10) || p_claim || chr(10)
    || encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex') || chr(10) || p_epoch::text,
    'UTF8'), p_key, 'sha256'), 'hex');
$$;

create function pg_temp.session(p_user uuid, p_flow text default 'onboarding', p_device uuid default null)
returns text language plpgsql as $$
declare
  token text;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  select s.claim_token into token
  from public.create_device_onboarding_session(null, null, '00:00:00', p_flow, p_device) s;
  reset role;
  return token;
end;
$$;

create function pg_temp.session_row(p_claim text)
returns public.device_onboarding_sessions language sql as $$
  select * from public.device_onboarding_sessions where claim_token_hash = public.hash_claim_token(p_claim);
$$;

create function pg_temp.session_status(p_claim text)
returns text language sql as $$
  select status::text from public.device_onboarding_sessions where claim_token_hash = public.hash_claim_token(p_claim);
$$;

create function pg_temp.bind(p_user uuid, p_claim text, p_uid text)
returns text language plpgsql as $$
declare
  result text;
  target_session uuid := (pg_temp.session_row(p_claim)).id;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    perform public.bind_device_onboarding_session(target_session, p_uid);
    result := 'bound';
  exception when others then
    result := 'raised: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.redeem(p_claim text, p_uid text, p_token text, p_epoch bigint, p_key_hex text, p_proof text, p_firmware text default '3.0.0')
returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  begin
    result := public.redeem_device_claim_with_identity(p_claim, p_uid, p_token, p_epoch, 'hmac-sha256-v1', p_key_hex, p_proof, null, p_firmware, null);
  exception when others then
    result := jsonb_build_object('status', 'raised', 'reason', sqlerrm);
  end;
  reset role;
  return result;
end;
$$;

-- The real board for seed p_seed answering a claim.
create function pg_temp.redeem_board(p_seed text, p_claim text, p_token text, p_epoch bigint default 0, p_send_key boolean default true, p_firmware text default '3.0.0')
returns jsonb language sql as $$
  select pg_temp.redeem(
    p_claim, pg_temp.uid(p_seed), p_token, p_epoch,
    case when p_send_key then pg_temp.khex(p_seed) end,
    pg_temp.proof_k(pg_temp.k(p_seed), pg_temp.uid(p_seed), p_claim, p_token, p_epoch),
    p_firmware);
$$;

-- An old AO_ board (MAC ID) on new firmware with key seed p_seed.
create function pg_temp.redeem_mac_board(p_seed text, p_uid text, p_claim text, p_token text, p_epoch bigint default 0, p_send_key boolean default true)
returns jsonb language sql as $$
  select pg_temp.redeem(
    p_claim, p_uid, p_token, p_epoch,
    case when p_send_key then pg_temp.khex(p_seed) end,
    pg_temp.proof_k(pg_temp.k(p_seed), p_uid, p_claim, p_token, p_epoch));
$$;

-- Shipped firmware: the old RPC. Returns the session status, or "raised: ...".
create function pg_temp.old_redeem(p_claim text, p_uid text, p_token text, p_epoch bigint default 0)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  begin
    select s.status::text into result
    from public.redeem_device_onboarding_claim(p_claim, p_uid, null, '2.0.0', null, p_token, p_epoch) s;
  exception when others then
    result := 'raised: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.owner_of(p_uid text)
returns uuid language sql as $$
  select m.user_id
  from public.device_memberships m
  join public.devices d on d.id = m.device_id
  where d.hardware_uid = p_uid and m.role = 'owner' and m.status = 'approved';
$$;

create function pg_temp.device_id(p_uid text)
returns uuid language sql as $$
  select id from public.devices where hardware_uid = p_uid;
$$;

create function pg_temp.event_count(p_kind text default null)
returns bigint language sql as $$
  select count(*) from public.device_identity_events where p_kind is null or kind = p_kind;
$$;

-- A self-built board registered and claimed by p_user through the normal
-- flow (session, bind, redeem). Returns the answer.
create function pg_temp.register_board(p_user uuid, p_seed text, p_token text)
returns jsonb language plpgsql as $$
declare
  claim text := pg_temp.session(p_user);
begin
  perform pg_temp.bind(p_user, claim, pg_temp.uid(p_seed));
  return pg_temp.redeem_board(p_seed, claim, p_token);
end;
$$;

-- The tests age event rows to move a limit's window; the append-only guard
-- is switched off for that inside this rolled-back transaction only.
alter table public.device_identity_events disable trigger device_identity_events_append_only;

insert into auth.users (id, email, aud, role) values
  ('22000000-0000-4000-8000-00000000000a', 't22-owner@example.test', 'authenticated', 'authenticated');

select id as dev_x from public.register_factory_device('AO_T22_000X', 't22-x') \gset
select id as dev_y from public.register_factory_device('AO_T22_000Y', 't22-y') \gset
select id as dev_z from public.register_factory_device('AO_T22_000Z', 't22-z') \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000X') is not null as claimed \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000Y') is not null as claimed \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000Z') is not null as claimed \gset
-- Claims cancel nothing from here on; start each board with an empty queue.
delete from public.device_commands where device_id in (:'dev_x', :'dev_y', :'dev_z');

-- Owner inserts one command directly; returns 'ok' or the error.
create function pg_temp.owner_insert(p_device uuid, p_day integer, p_requested_at timestamptz default null)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in('22000000-0000-4000-8000-00000000000a');
  set local role authenticated;
  begin
    insert into public.device_commands (device_id, kind, payload, requested_at)
    values (p_device, 'set_day_state', jsonb_build_object('local_date', (date '2026-01-01' + p_day)::text, 'is_done', true),
            coalesce(p_requested_at, now()));
    result := 'ok';
  exception when others then
    result := sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- The app's RPC path (queue_device_command as the owner).
create function pg_temp.owner_queue(p_device uuid, p_day integer)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in('22000000-0000-4000-8000-00000000000a');
  set local role authenticated;
  begin
    perform public.queue_device_command(p_device, 'set_day_state',
      jsonb_build_object('local_date', (date '2025-01-01' + p_day)::text, 'is_done', true));
    result := 'ok';
  exception when others then
    result := sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- The service-role path.
create function pg_temp.service_queue(p_device uuid, p_day integer)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.as_service();
  set local role service_role;
  begin
    perform public.queue_device_command(p_device, 'set_day_state',
      jsonb_build_object('local_date', (date '2024-01-01' + p_day)::text, 'is_done', true));
    result := 'ok';
  exception when others then
    result := sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 32 unfinished commands per board
-- ---------------------------------------------------------------------------

select set_config('t22.dev_x', :'dev_x', true) is not null as stored \gset
do $$
declare
  day integer;
  outcome text;
  dev uuid := current_setting('t22.dev_x')::uuid;
begin
  for day in 1..32 loop
    outcome := case when day % 2 = 0 then pg_temp.owner_insert(dev, day) else pg_temp.owner_queue(dev, day) end;
    if outcome <> 'ok' then
      raise exception 'SECURITY TEST FAILED: legitimate path broken: unfinished command % of 32 refused: %', day, outcome;
    end if;
  end loop;
end;
$$;

select pg_temp.owner_insert(:'dev_x', 33) as direct_33 \gset
select pg_temp.owner_queue(:'dev_x', 33) as rpc_33 \gset
select pg_temp.service_queue(:'dev_x', 33) as service_33 \gset
select pg_temp.assert(:'direct_33' like '%too many commands waiting%', 'a 33rd unfinished command was accepted (direct insert): ' || :'direct_33');
select pg_temp.assert(:'rpc_33' like '%too many commands waiting%', 'a 33rd unfinished command was accepted (queue_device_command): ' || :'rpc_33');
select pg_temp.assert(:'service_33' = 'ok', 'the service role was limited: ' || :'service_33');
-- Take the service-role row back out of the count for the checks below.
update public.device_commands set status = 'cancelled'
where device_id = :'dev_x' and payload ->> 'local_date' = (date '2024-01-01' + 33)::text;
select pg_temp.assert((select count(*) from public.device_commands where device_id = :'dev_x') = 33, 'a refused command was stored');
select pg_temp.assert(:'direct_33' not like '%' || :'dev_x' || '%', 'the error repeats an argument value');

-- Delivered still counts; applied, failed or cancelled frees the slot.
update public.device_commands set status = 'delivered', delivered_at = now()
where id = (select id from public.device_commands where device_id = :'dev_x' order by requested_at limit 1);
select pg_temp.owner_insert(:'dev_x', 34) as after_delivered \gset
select pg_temp.assert(:'after_delivered' like '%too many commands waiting%', 'a delivered command did not count as unfinished');
update public.device_commands set status = 'applied', applied_at = now()
where id = (select id from public.device_commands where device_id = :'dev_x' and status = 'delivered' limit 1);
select pg_temp.owner_insert(:'dev_x', 35) as after_applied \gset
select pg_temp.assert(:'after_applied' = 'ok', 'a finished command did not free its slot: ' || :'after_applied');

-- Another board is unaffected.
select pg_temp.owner_insert(:'dev_z', 1) as other_board \gset
select pg_temp.assert(:'other_board' = 'ok', 'one board''s queue limited another board: ' || :'other_board');

-- ---------------------------------------------------------------------------
-- 120 commands per board per hour
-- ---------------------------------------------------------------------------

select set_config('t22.dev_y', :'dev_y', true) is not null as stored \gset
do $$
declare
  day integer;
  outcome text;
  dev uuid := current_setting('t22.dev_y')::uuid;
begin
  for day in 1..120 loop
    -- A client cannot back-date to dodge the hourly count.
    outcome := pg_temp.owner_insert(dev, day, now() - interval '2 hours');
    if outcome <> 'ok' then
      raise exception 'SECURITY TEST FAILED: command % of 120 in an hour refused: %', day, outcome;
    end if;
    -- The board finishes each one at once, so only the hourly limit applies.
    update public.device_commands set status = 'applied', applied_at = now()
    where device_id = dev and status = 'queued';
  end loop;
end;
$$;

select pg_temp.assert(
  (select bool_and(requested_at > now() - interval '1 minute') from public.device_commands where device_id = :'dev_y'),
  'a client back-dated requested_at'
);
select pg_temp.owner_insert(:'dev_y', 121) as hourly_121 \gset
select pg_temp.service_queue(:'dev_y', 121) as hourly_service \gset
select pg_temp.assert(:'hourly_121' like '%in the last hour%', 'a 121st command in an hour was accepted: ' || :'hourly_121');
select pg_temp.assert(:'hourly_service' = 'ok', 'the service role was limited by the hourly count: ' || :'hourly_service');

-- The hour moves on.
update public.device_commands set requested_at = now() - interval '61 minutes' where device_id = :'dev_y';
select pg_temp.owner_insert(:'dev_y', 122) as next_hour \gset
select pg_temp.assert(:'next_hour' = 'ok', 'the hourly limit did not clear: ' || :'next_hour');

select pg_temp.owner_insert(:'dev_z', 2) as other_board_2 \gset
select pg_temp.assert(:'other_board_2' = 'ok', 'one board''s hourly count limited another board: ' || :'other_board_2');

-- The payload limit (20261212108000) still applies.
select pg_temp.sign_in('22000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
do $$
begin
  insert into public.device_commands (device_id, kind, payload)
  values (current_setting('t22.dev_y')::uuid, 'apply_history_draft', jsonb_build_object('blob', repeat('x', 13000)));
  perform set_config('t22.big', 'accepted', true);
exception when others then
  perform set_config('t22.big', 'refused', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t22.big') = 'refused', 'the payload size limit no longer applies');

-- ---------------------------------------------------------------------------
-- Ways out and system paths are never blocked by a full queue
-- ---------------------------------------------------------------------------

select id as dev_w from public.register_factory_device('AO_T22_000W', 't22-w') \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000W') is not null as claimed \gset
delete from public.device_commands where device_id = :'dev_w';
select set_config('t22.dev_w', :'dev_w', true) is not null as stored \gset
do $$
declare
  day integer;
  outcome text;
begin
  for day in 1..32 loop
    outcome := pg_temp.owner_insert(current_setting('t22.dev_w')::uuid, 100 + day);
    if outcome <> 'ok' then
      raise exception 'SECURITY TEST FAILED: setup: command % of 32 refused: %', day, outcome;
    end if;
  end loop;
end;
$$;
select pg_temp.owner_insert(:'dev_w', 200) as w_full \gset
select pg_temp.assert(:'w_full' like '%too many commands waiting%', 'setup: board W is not full: ' || :'w_full');

select pg_temp.sign_in('22000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
do $$
begin
  perform public.enter_wifi_recovery_from_app(current_setting('t22.dev_w')::uuid, gen_random_uuid());
  perform set_config('t22.recovery', 'ok', true);
exception when others then
  perform set_config('t22.recovery', sqlerrm, true);
end;
$$;
do $$
begin
  perform public.request_device_factory_reset_from_app(current_setting('t22.dev_w')::uuid, gen_random_uuid());
  perform set_config('t22.reset', 'ok', true);
exception when others then
  perform set_config('t22.reset', sqlerrm, true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t22.recovery') = 'ok', 'a full queue blocked Wi-Fi recovery: ' || current_setting('t22.recovery'));
select pg_temp.assert(current_setting('t22.reset') = 'ok', 'a full queue blocked a factory reset: ' || current_setting('t22.reset'));

-- Account deletion queues a factory reset on every board the account owns
-- (it swallows errors, so check the row itself).
select pg_temp.as_service() is not null as service \gset
select public.queue_factory_reset_for_user_devices('22000000-0000-4000-8000-00000000000a') as reset_queued \gset
select pg_temp.assert(
  exists (
    select 1 from public.device_commands
    where device_id = :'dev_w' and kind = 'factory_reset' and status = 'queued' and payload ->> 'source' = 'account_deletion'
  ),
  'account deletion wrote no factory reset for a board with a full queue'
);

-- ---------------------------------------------------------------------------
-- An old pile (more than 24 hours) and cancelled commands do not lock a board
-- ---------------------------------------------------------------------------

select id as dev_old from public.register_factory_device('AO_T22_0OLD', 't22-old') \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_0OLD') is not null as claimed \gset
delete from public.device_commands where device_id = :'dev_old';
-- 40 queued commands from a board offline for days (written here as the
-- table owner with no request role, which is not limited, so the dates
-- stand).
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true) is not null as cleared \gset
insert into public.device_commands (device_id, kind, payload, requested_at)
select :'dev_old', 'set_day_state', jsonb_build_object('local_date', (date '2023-01-01' + n)::text, 'is_done', true), now() - interval '2 days'
from generate_series(1, 40) n;
select pg_temp.owner_insert(:'dev_old', 300) as old_pile \gset
select pg_temp.assert(:'old_pile' = 'ok', 'an old pile of unfinished commands locked the board: ' || :'old_pile');

select id as dev_v from public.register_factory_device('AO_T22_000V', 't22-v') \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000V') is not null as claimed \gset
delete from public.device_commands where device_id = :'dev_v';
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true) is not null as cleared \gset
insert into public.device_commands (device_id, kind, payload, status)
select :'dev_v', 'set_day_state', jsonb_build_object('local_date', (date '2023-01-01' + n)::text, 'is_done', true), 'cancelled'
from generate_series(1, 130) n;
select pg_temp.owner_insert(:'dev_v', 1) as after_cancelled \gset
select pg_temp.assert(:'after_cancelled' = 'ok', 'cancelled commands counted towards the hourly limit: ' || :'after_cancelled');

-- The reviewer's path: the app's day-state RPC fills the queue of an offline
-- board, then remote-reset removal still works.
select id as dev_u from public.register_factory_device('AO_T22_000U', 't22-u') \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000U') is not null as claimed \gset
delete from public.device_commands where device_id = :'dev_u';
select set_config('t22.dev_u', :'dev_u', true) is not null as stored \gset
select pg_temp.sign_in('22000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
do $$
declare
  i integer;
begin
  for i in 1..32 loop
    perform public.request_day_state_from_app(current_setting('t22.dev_u')::uuid, current_date - i, true, gen_random_uuid(), now(), null);
  end loop;
end;
$$;
do $$
begin
  perform public.request_day_state_from_app(current_setting('t22.dev_u')::uuid, current_date - 40, true, gen_random_uuid(), now(), null);
  perform set_config('t22.u_33', 'ok', true);
exception when others then
  perform set_config('t22.u_33', sqlerrm, true);
end;
$$;
do $$
begin
  perform public.remove_device_from_account_from_app(current_setting('t22.dev_u')::uuid, gen_random_uuid(), true);
  perform set_config('t22.u_remove', 'ok', true);
exception when others then
  perform set_config('t22.u_remove', sqlerrm, true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t22.u_33') like '%too many commands waiting%', 'the app''s day-state RPC passed the queue limit: ' || current_setting('t22.u_33'));
select pg_temp.assert(current_setting('t22.u_remove') = 'ok', 'a full queue blocked remote-reset removal: ' || current_setting('t22.u_remove'));

-- ---------------------------------------------------------------------------
-- N3: the ways out are not a flood channel. For a client: at most one
-- unfinished factory_reset and one enter_wifi_recovery per board, and they
-- count towards the hourly limit.
-- ---------------------------------------------------------------------------

select id as dev_f from public.register_factory_device('AO_T22_000F', 't22-f') \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000F') is not null as claimed \gset
delete from public.device_commands where device_id = :'dev_f';
select set_config('t22.dev_f', :'dev_f', true) is not null as stored \gset

-- The reviewer's flood: 500 direct inserts of each kind.
select pg_temp.sign_in('22000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
do $$
begin
  insert into public.device_commands (device_id, kind, payload)
  select current_setting('t22.dev_f')::uuid, 'factory_reset', jsonb_build_object('pad', repeat('x', 11000)) from generate_series(1, 500);
exception when others then
  perform set_config('t22.flood_reset', sqlerrm, true);
end;
$$;
do $$
begin
  insert into public.device_commands (device_id, kind, payload)
  select current_setting('t22.dev_f')::uuid, 'enter_wifi_recovery', '{}' from generate_series(1, 500);
exception when others then
  perform set_config('t22.flood_recovery', sqlerrm, true);
end;
$$;
-- One at a time: the first of each kind goes in, the second does not.
do $$
declare
  kind_name text;
  n integer;
begin
  foreach kind_name in array array['factory_reset', 'enter_wifi_recovery'] loop
    for n in 1..3 loop
      begin
        execute 'insert into public.device_commands (device_id, kind, payload) values ($1, $2::public.device_command_kind, ''{}'')'
          using current_setting('t22.dev_f')::uuid, kind_name;
      exception when others then
        perform set_config('t22.single_' || kind_name, sqlerrm, true);
      end;
    end loop;
  end loop;
end;
$$;
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'dev_f' and kind = 'factory_reset' and status in ('queued', 'delivered')) = 1
  and (select count(*) from public.device_commands where device_id = :'dev_f' and kind = 'enter_wifi_recovery' and status in ('queued', 'delivered')) = 1,
  'a client queued more than one unfinished factory_reset or enter_wifi_recovery: '
    || (select string_agg(kind || ':' || status || '=' || n, ', ') from (select kind::text, status::text, count(*) n from public.device_commands where device_id = :'dev_f' group by 1, 2) c)
);
select pg_temp.assert(current_setting('t22.single_factory_reset', true) like '%already on its way%', 'a second direct factory_reset was not refused');

-- The app's RPCs still work on a second tap (the queued one is replaced).
select pg_temp.sign_in('22000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
do $$
begin
  perform public.request_device_factory_reset_from_app(current_setting('t22.dev_f')::uuid, gen_random_uuid());
  perform public.request_device_factory_reset_from_app(current_setting('t22.dev_f')::uuid, gen_random_uuid());
  perform public.enter_wifi_recovery_from_app(current_setting('t22.dev_f')::uuid, gen_random_uuid());
  perform public.enter_wifi_recovery_from_app(current_setting('t22.dev_f')::uuid, gen_random_uuid());
  perform set_config('t22.double_tap', 'ok', true);
exception when others then
  perform set_config('t22.double_tap', sqlerrm, true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t22.double_tap') = 'ok', 'a second tap in the app was refused: ' || current_setting('t22.double_tap'));
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'dev_f' and kind in ('factory_reset', 'enter_wifi_recovery') and status = 'queued') = 2,
  'the app''s second taps left more than one unfinished command of a kind'
);

-- They count towards the hourly limit.
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true) is not null as cleared \gset
update public.device_commands set status = 'applied' where device_id = :'dev_f';
insert into public.device_commands (device_id, kind, payload, status)
select :'dev_f', 'set_day_state', jsonb_build_object('local_date', (date '2022-01-01' + n)::text, 'is_done', true), 'applied'
from generate_series(1, 120) n;
select pg_temp.sign_in('22000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
do $$
begin
  perform public.request_device_factory_reset_from_app(current_setting('t22.dev_f')::uuid, gen_random_uuid());
  perform set_config('t22.reset_hourly', 'ok', true);
exception when others then
  perform set_config('t22.reset_hourly', sqlerrm, true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t22.reset_hourly') like '%in the last hour%', 'factory_reset is outside the hourly limit: ' || current_setting('t22.reset_hourly'));
-- The service role (account deletion job) is still never limited.
select pg_temp.service_queue(:'dev_f', 500) as service_after_hourly \gset
select pg_temp.assert(:'service_after_hourly' = 'ok', 'the service role was limited: ' || :'service_after_hourly');

-- ---------------------------------------------------------------------------
-- A delivered reset or recovery the board never acknowledged (it reset
-- first) blocks only for 15 minutes
-- ---------------------------------------------------------------------------

select id as dev_d from public.register_factory_device('AO_T22_000D', 't22-d') \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000D') is not null as claimed \gset
delete from public.device_commands where device_id = :'dev_d';
select set_config('t22.dev_d', :'dev_d', true) is not null as stored \gset
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true) is not null as cleared \gset
insert into public.device_commands (device_id, kind, payload, status, requested_at, delivered_at)
values
  (:'dev_d', 'factory_reset', '{}', 'delivered', now() - interval '3 days', now() - interval '3 days'),
  (:'dev_d', 'enter_wifi_recovery', '{}', 'delivered', now() - interval '3 days', now() - interval '3 days');

create function pg_temp.app_call(p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in('22000000-0000-4000-8000-00000000000a');
  set local role authenticated;
  begin
    execute p_sql;
    result := 'ok';
  exception when others then
    result := sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

select pg_temp.app_call(format('select public.request_device_factory_reset_from_app(%L::uuid, gen_random_uuid())', :'dev_d')) as old_reset \gset
select pg_temp.app_call(format('select public.request_device_factory_reset_from_app(%L::uuid, gen_random_uuid())', :'dev_d')) as old_reset_again \gset
select pg_temp.app_call(format('select public.enter_wifi_recovery_from_app(%L::uuid, gen_random_uuid())', :'dev_d')) as old_recovery \gset
select pg_temp.app_call(format('select public.enter_wifi_recovery_from_app(%L::uuid, gen_random_uuid())', :'dev_d')) as old_recovery_again \gset
select pg_temp.assert(:'old_reset' = 'ok' and :'old_recovery' = 'ok',
  'a 3-day-old delivered reset or recovery blocked the app: ' || :'old_reset' || ', ' || :'old_recovery');
select pg_temp.assert(:'old_reset_again' = 'ok' and :'old_recovery_again' = 'ok',
  'the app''s double tap was refused: ' || :'old_reset_again' || ', ' || :'old_recovery_again');
select pg_temp.app_call(format('select public.remove_device_from_account_from_app(%L::uuid, gen_random_uuid(), true)', :'dev_d')) as old_remove \gset
select pg_temp.assert(:'old_remove' = 'ok', 'a 3-day-old delivered reset blocked remote-reset removal: ' || :'old_remove');

-- A fresh (1-minute-old) delivered one still blocks a direct second insert.
select id as dev_e from public.register_factory_device('AO_T22_000E', 't22-e') \gset
select public.claim_device_for_user('22000000-0000-4000-8000-00000000000a', 'AO_T22_000E') is not null as claimed \gset
delete from public.device_commands where device_id = :'dev_e';
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true) is not null as cleared \gset
insert into public.device_commands (device_id, kind, payload, status, requested_at, delivered_at)
values (:'dev_e', 'factory_reset', '{}', 'delivered', now() - interval '1 minute', now() - interval '1 minute');
select pg_temp.app_call(format('insert into public.device_commands (device_id, kind, payload) values (%L::uuid, ''factory_reset'', ''{}'')', :'dev_e')) as fresh_direct \gset
select pg_temp.assert(:'fresh_direct' like '%already on its way%', 'a 1-minute-old delivered reset did not block a direct second insert: ' || :'fresh_direct');

rollback;
