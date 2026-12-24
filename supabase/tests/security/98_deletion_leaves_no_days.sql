-- Account deletion (20261224131000).
--
-- Fails if: one deletion that can't be done stops the others; it goes unnoticed
-- or is not tried again; the board of a deleted account keeps its habit name, time
-- zone, days, snapshots or commands; a board that still has an account, or was
-- removed by someone who still has one, loses anything; clients can run the jobs.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.u(p_letter text)
returns uuid language sql immutable as $$ select ('98000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

create function pg_temp.board(p_letter text, p_uid text)
returns uuid language plpgsql as $$
declare board uuid;
begin
  select id into board from public.register_factory_device(p_uid, p_uid || '-token');
  perform public.claim_device_for_user(pg_temp.u(p_letter), p_uid);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => p_uid, p_device_auth_token => p_uid || '-token', p_revision => 4,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (select jsonb_agg('[true,true,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    p_settings => '{"name":"A private habit","timezone":"Pacific/Chatham","weekly_target":3}'::jsonb,
    p_generated_at => now());
  reset role;
  return board;
end;
$$;

create function pg_temp.kept(p_device uuid)
returns bigint language sql as $$
  select (select count(*) from public.device_day_states where device_id = p_device)
    + (select count(*) from public.device_day_events where device_id = p_device)
    + (select count(*) from public.device_runtime_snapshots where device_id = p_device)
    + (select count(*) from public.device_commands where device_id = p_device);
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't98-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c', 'd']) letter;
select pg_temp.board('a', 'AO_T98_000A') as dev_a \gset
select pg_temp.board('b', 'AO_T98_000B') as dev_b \gset
select pg_temp.board('c', 'AO_T98_000C') as dev_c \gset
select pg_temp.board('d', 'AO_T98_000D') as dev_d \gset
select pg_temp.assert(pg_temp.kept(:'dev_a') > 0 and pg_temp.kept(:'dev_d') > 0, 'setup: the boards have no days');

-- c only takes the board out of the account.
select
  set_config('request.jwt.claim.sub', pg_temp.u('c')::text, true),
  set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('c'), 'role', 'authenticated')::text, true) \g /dev/null
select public.finalize_device_account_removal(:'dev_c', pg_temp.u('c'), 'account_only') is not null as removed \gset

-- a and b are due. b can't be finished.
insert into public.account_deletion_requests (user_id, status, last_requested_at)
select pg_temp.u(letter), 'pending', now() - interval '10 days'
from unnest(array['b', 'a']) letter;
create function pg_temp.refuse() returns trigger language plpgsql as $$
begin
  if new.user_id = '98000000-0000-4000-8000-00000000000b' and new.status = 'completed' then
    raise exception 'made-up fault';
  end if;
  return new;
end;
$$;
create trigger t98_refuse before update on public.account_deletion_requests for each row execute function pg_temp.refuse();

do $$ begin
  perform public.process_pending_account_deletions();
exception when others then
  perform set_config('t98.fault', sqlerrm, true);
end $$;
select pg_temp.assert(coalesce(current_setting('t98.fault', true), '') = '', 'one faulty deletion stopped all others');
select pg_temp.assert(not exists (select 1 from auth.users where id = pg_temp.u('a')), 'a deletion that was due is not done');
select pg_temp.assert(exists (select 1 from auth.users where id = pg_temp.u('b')), 'the faulty deletion was half done');
select pg_temp.assert(
  (select status from public.account_deletion_requests where user_id = pg_temp.u('b')) = 'pending', 'the faulty deletion is not tried again');

do $$ begin
  perform public.check_overdue_account_deletions();
  perform set_config('t98.overdue', 'silent', true);
exception when raise_exception then
  perform set_config('t98.overdue', 'told', true);
end $$;
select pg_temp.assert(current_setting('t98.overdue') = 'told', 'an overdue deletion goes unnoticed');

-- Nothing goes in the days in which a deletion can be called off.
select public.erase_boards_of_deleted_accounts() as early \gset
select pg_temp.assert(:early = 0 and pg_temp.kept(:'dev_a') > 0, 'the days went too early');
update public.devices set account_removal_completed_at = now() - interval '9 days' where id in (:'dev_a', :'dev_c');
select public.erase_boards_of_deleted_accounts() as erased \gset
select pg_temp.assert(:erased = 1, 'expected one erased board, not ' || :erased);
select pg_temp.assert(pg_temp.kept(:'dev_a') = 0, 'the board of a deleted account keeps days, snapshots or commands');
select pg_temp.assert(
  (select name = 'AddOne' and timezone = 'UTC' from public.devices where id = :'dev_a'),
  'the board of a deleted account keeps the habit name or time zone');
select pg_temp.assert(pg_temp.kept(:'dev_c') > 0, 'a board lost its days although the person who removed it still has an account');
select pg_temp.assert(
  pg_temp.kept(:'dev_d') > 0 and (select timezone from public.devices where id = :'dev_d') = 'Pacific/Chatham',
  'a board in an account lost something');
select pg_temp.assert(not exists (
  select 1 from unnest(array['anon', 'authenticated']) as client(role),
    unnest(array['public.erase_boards_of_deleted_accounts()', 'public.check_overdue_account_deletions()', 'public.process_pending_account_deletions()']) as job(name)
  where has_function_privilege(client.role, job.name, 'execute')), 'a client can run the jobs');

rollback;
