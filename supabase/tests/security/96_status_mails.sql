-- Status mails: who may read the figures, and what is counted.
--
-- Fails if: a person can read or change anything of it, an account that never used its code, one
-- of our own accounts or their boards is counted, a board that only changed hands is called new,
-- a figure of what is stuck is wrong, or two runs can happen at once.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.fails(p_sql text)
returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when others then
  return true;
end;
$$;

create temp table before as select public.ops_status(now() - interval '1 day') as was;
create function pg_temp.more(p_key text)
returns integer language sql as $$
  select (public.ops_status(now() - interval '1 day') ->> p_key)::integer - (was ->> p_key)::integer from before;
$$;

insert into auth.users (id, email, email_confirmed_at)
select ('96000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'test-status-' || n || '@example.invalid',
  case n when 1 then now() - interval '1 hour' when 2 then now() - interval '40 days' when 3 then null else now() - interval '1 hour' end
from generate_series(1, 4) as n;
insert into public.ops_ignored_users values ('96000000-0000-4000-8000-000000000004');

select pg_temp.assert(pg_temp.more('people') = 2, 'an unused code or our own account was counted');
select pg_temp.assert(pg_temp.more('people_new') = 1 and pg_temp.more('people_30d') = 1, 'the new people are wrong');

-- 1: self-built, new. 2: self-built long ago, new owner. 3: made by us. 4: ours, self-built.
insert into public.devices (id, hardware_uid, last_seen_at)
select ('96000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 'test-status-' || n,
  now() - case n when 1 then interval '1 minute' when 2 then interval '20 hours' when 3 then interval '20 days' else interval '1 minute' end
from generate_series(1, 4) as n;
insert into public.device_identities (device_id, proof_alg, proof_key, uid_kind, origin, created_at)
select ('96000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 'hmac-sha256-v1', extensions.gen_random_bytes(32), 'fingerprint', 'self_registered',
  now() - case n when 2 then interval '90 days' else interval '2 hours' end
from unnest(array[1, 2, 4]) as n;
insert into public.device_memberships (device_id, user_id, role, status, created_at)
select ('96000000-0000-4000-9000-' || lpad(board::text, 12, '0'))::uuid, ('96000000-0000-4000-8000-' || lpad(person::text, 12, '0'))::uuid, 'owner', 'approved', now() - interval '1 hour'
from (values (1, 1), (2, 2), (3, 2), (4, 4)) as pairs (board, person);

-- 5: self-built, removed again. 6: self-built last week, from one person to another.
insert into public.devices (id, hardware_uid, last_seen_at)
select ('96000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 'test-status-' || n, now() - interval '20 days' from generate_series(5, 6) as n;
insert into public.device_identities (device_id, proof_alg, proof_key, uid_kind, origin, created_at)
select ('96000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 'hmac-sha256-v1', extensions.gen_random_bytes(32), 'fingerprint', 'self_registered', now() - interval '7 days'
from generate_series(5, 6) as n;
insert into public.device_memberships (device_id, user_id, role, status, created_at) values
  ('96000000-0000-4000-9000-000000000005', '96000000-0000-4000-8000-000000000001', 'owner', 'revoked', now() - interval '1 hour'),
  ('96000000-0000-4000-9000-000000000006', '96000000-0000-4000-8000-000000000001', 'owner', 'revoked', now() - interval '7 days'),
  ('96000000-0000-4000-9000-000000000006', '96000000-0000-4000-8000-000000000002', 'owner', 'approved', now() - interval '1 hour');

select pg_temp.assert(pg_temp.more('boards') = 4 and pg_temp.more('boards_self_built') = 3, 'the boards are wrong');
select pg_temp.assert(pg_temp.more('self_built_new') = 1, 'a board that changed hands, was removed, or is ours, was called new');
select pg_temp.assert(pg_temp.more('boards_seen_7d') = 2, 'the connected boards are wrong');
select pg_temp.assert(pg_temp.more('seen_2d') = 3 and pg_temp.more('seen_3h') = 2, 'our own boards must count for "does the server answer"');
select pg_temp.assert((public.ops_status() ->> 'people_new')::integer = 0 and (public.ops_status() ->> 'self_built_new')::integer = 0, 'the first run calls everybody new');

insert into public.device_day_states (device_id, local_date, is_done, effective_at, updated_from, history_era)
select ('96000000-0000-4000-9000-' || lpad(board::text, 12, '0'))::uuid, current_date, is_done, now(), 'device', 1
from (values (1, true), (2, false), (4, true)) as days (board, is_done);
select pg_temp.assert(pg_temp.more('boards_used_7d') = 1, 'the used boards are wrong');

-- Stuck: only the first. The second is for a board that is off, the third is young.
insert into public.device_commands (device_id, kind, payload, status, requested_at)
select ('96000000-0000-4000-9000-' || lpad(board::text, 12, '0'))::uuid, 'sync_settings', '{}', 'queued', now() - age
from (values (1, interval '2 hours'), (3, interval '2 hours'), (1, interval '1 minute')) as commands (board, age);
select pg_temp.assert(pg_temp.more('commands_stuck') = 1, 'the stuck changes are wrong');

insert into public.problem_reports (user_id, message, created_at)
values ('96000000-0000-4000-8000-000000000001', 'old', now() - interval '4 hours'), ('96000000-0000-4000-8000-000000000001', 'new', now());
select pg_temp.assert(pg_temp.more('reports_waiting') = 1, 'the waiting reports are wrong');
update auth.users set confirmation_sent_at = now() - interval '3 days', recovery_sent_at = now() - interval '1 hour' where id = '96000000-0000-4000-8000-000000000001';
update auth.users set confirmation_sent_at = now() - interval '2 hours' where id = '96000000-0000-4000-8000-000000000003';
update auth.users set confirmation_sent_at = now() - interval '2 days' where id = '96000000-0000-4000-8000-000000000002';
select pg_temp.assert(pg_temp.more('sign_in_mails_1d') = 2, 'the sign-in mails of the last day are wrong');
select pg_temp.assert(public.ops_status() ? 'file_bytes' and public.ops_status() ? 'cron_failures_1d' and (public.ops_status() ->> 'database_bytes')::bigint > 0, 'a figure is missing');

set local role service_role;
select pg_temp.assert(public.ops_begin_run(), 'the first run was refused');
select pg_temp.assert(not public.ops_begin_run(), 'two runs at once');
select public.ops_end_run();
select pg_temp.assert(public.ops_begin_run(), 'no run after the last one ended');
update public.ops_state set updated_at = now() - interval '6 minutes' where key = 'run';
select pg_temp.assert(public.ops_begin_run(), 'a run that died blocks the next one');
select pg_temp.assert(pg_temp.fails('select * from public.ops_ignored_users'), 'the job can read which accounts are ours');
reset role;

set local role authenticated;
select pg_temp.assert(pg_temp.fails('select * from public.ops_state') and pg_temp.fails('select * from public.ops_ignored_users'), 'a person can read the tables');
select pg_temp.assert(pg_temp.fails('select public.ops_status()') and pg_temp.fails('select public.ops_begin_run()') and pg_temp.fails('select public.ops_end_run()'), 'a person can call the functions');
reset role;
set local role anon;
select pg_temp.assert(pg_temp.fails('select * from public.ops_state') and pg_temp.fails('select public.ops_status()'), 'a visitor can read the figures');
reset role;

rollback;
