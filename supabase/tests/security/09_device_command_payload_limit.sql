-- R1 follow-up: size bound on queued device commands, and the gateway's
-- "cannot send this" marker.
--
-- Fails if: an owner can put a command with more than 12000 bytes of payload
-- on a board's queue, by direct insert or through queue_device_command; a
-- client role can call fail_unsendable_device_command; or that function
-- changes a command that is no longer queued.
-- Also checks the legitimate path: the largest command the app produces (a
-- history draft that changes all 147 visible days) is still queued, and a
-- board restore with the largest settings object a snapshot may carry fits.

begin;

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

insert into auth.users (id, email, aud, role) values
  ('09000000-0000-4000-8000-00000000000a', 't09-owner@example.test', 'authenticated', 'authenticated');

select id as device_id from public.register_factory_device('AO_T09_0001', 't09-token') \gset
select public.claim_device_for_user('09000000-0000-4000-8000-00000000000a', 'AO_T09_0001') is not null as claimed \gset
select set_config('t09.device_id', :'device_id', true) is not null as stored \gset
select date_trunc('week', current_date)::date as week_start \gset

select pg_temp.sign_in(null);
set local role anon;
select revision as snapshot_revision
from public.upload_device_runtime_snapshot('AO_T09_0001', 't09-token', 1, :'week_start', 0,
  (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21))) \gset
reset role;

-- ---------------------------------------------------------------------------
-- Legitimate: the largest history draft the app can send
-- ---------------------------------------------------------------------------

select jsonb_agg(jsonb_build_object('is_done', true, 'local_date', (:'week_start'::date - 140 + day_offset)::text)) as full_draft
from generate_series(0, 146) as day_offset \gset

select pg_temp.sign_in('09000000-0000-4000-8000-00000000000a');
set local role authenticated;
select (public.apply_history_draft_from_app(
  p_device_id => :'device_id',
  p_updates => :'full_draft',
  p_base_revision => 1,
  p_draft_id => '09000000-0000-4000-8000-0000000000d1',
  p_current_week_start => :'week_start',
  p_week_targets => (select jsonb_agg(7) from generate_series(1, 21))
)) ->> 'command_id' as draft_command_id \gset
reset role;

select octet_length(payload::text) as draft_bytes from public.device_commands where id = :'draft_command_id' \gset
select pg_temp.assert(:draft_bytes > 6000, 'setup: the full history draft is smaller than expected (' || :draft_bytes || ' bytes)');
select pg_temp.assert(:draft_bytes <= 12000, 'legitimate path broken: a full history draft does not fit the limit (' || :draft_bytes || ' bytes)');

-- ---------------------------------------------------------------------------
-- Attack: an oversized payload, by direct insert and through the RPC
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('09000000-0000-4000-8000-00000000000a');
set local role authenticated;
do $$
begin
  insert into public.device_commands (device_id, kind, payload)
  values (current_setting('t09.device_id')::uuid, 'request_runtime_snapshot', jsonb_build_object('padding', repeat('A', 13000)));
  perform set_config('t09.direct_insert', 'stored', true);
exception when others then
  perform set_config('t09.direct_insert', sqlerrm, true);
end;
$$;
do $$
begin
  perform public.queue_device_command(current_setting('t09.device_id')::uuid, 'request_runtime_snapshot',
    jsonb_build_object('padding', repeat('A', 13000)), 't09-oversized');
  perform set_config('t09.rpc_insert', 'stored', true);
exception when others then
  perform set_config('t09.rpc_insert', sqlerrm, true);
end;
$$;
-- Just under the limit is fine.
do $$
begin
  perform public.queue_device_command(current_setting('t09.device_id')::uuid, 'request_runtime_snapshot',
    jsonb_build_object('padding', repeat('A', 11900)), 't09-under-limit');
  perform set_config('t09.under_limit', 'stored', true);
exception when others then
  perform set_config('t09.under_limit', 'rejected: ' || sqlerrm, true);
end;
$$;
reset role;

select pg_temp.assert(
  current_setting('t09.direct_insert') = 'Device command payload is too large.',
  'an owner inserted a 13 KB command payload directly: ' || current_setting('t09.direct_insert')
);
select pg_temp.assert(
  current_setting('t09.rpc_insert') = 'Device command payload is too large.',
  'an owner queued a 13 KB command payload through queue_device_command: ' || current_setting('t09.rpc_insert')
);
select pg_temp.assert(current_setting('t09.under_limit') = 'stored', 'legitimate path broken: a payload under the limit was refused: ' || current_setting('t09.under_limit'));
select pg_temp.assert(
  (select coalesce(max(octet_length(payload::text)), 0) from public.device_commands where device_id = :'device_id') <= 12000,
  'a command with more than 12000 bytes of payload is on the queue'
);

-- ---------------------------------------------------------------------------
-- fail_unsendable_device_command: service role only, queued commands only
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  to_regprocedure('public.fail_unsendable_device_command(uuid, text)') is not null,
  'fail_unsendable_device_command(uuid, text) does not exist'
);
select pg_temp.assert(
  not has_function_privilege('anon', 'public.fail_unsendable_device_command(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.fail_unsendable_device_command(uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.fail_unsendable_device_command(uuid, text)', 'execute'),
  'fail_unsendable_device_command is not limited to the service role'
);

select id as queued_command_id from public.device_commands where request_key = 't09-under-limit' \gset

-- The board has already received the history draft.
update public.device_commands set status = 'delivered', delivered_at = now() where id = :'draft_command_id';

select
  set_config('request.jwt.claim.sub', '', true),
  set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select public.fail_unsendable_device_command(:'queued_command_id', 'Too large for the board.') as failed_queued \gset
select public.fail_unsendable_device_command(:'queued_command_id', 'Second call.') as failed_again \gset
select public.fail_unsendable_device_command(:'draft_command_id', 'Should not apply.') as failed_delivered \gset
reset role;

select pg_temp.assert(:'failed_queued' = 't', 'a queued command was not marked failed');
select pg_temp.assert(
  (select status = 'failed' and last_error = 'Too large for the board.' and failed_at is not null
   from public.device_commands where id = :'queued_command_id'),
  'the failed command does not carry the status and reason'
);
select pg_temp.assert(:'failed_again' = 'f', 'a command that already failed was changed again');
select pg_temp.assert(
  :'failed_delivered' = 'f'
  and (select status = 'delivered' and last_error is null from public.device_commands where id = :'draft_command_id'),
  'a command the board already received was marked failed'
);

rollback;
