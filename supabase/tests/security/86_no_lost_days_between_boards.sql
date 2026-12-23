-- No lost days when a command and the board cross (20261222100800).
--
-- Fails if: a restore can carry a revision at or below the receiving board's;
-- a refused "start a new habit" leaves the board waiting for good, or is sent
-- again without end; a board that was in an account before loses the start of
-- its time without one; a name is cut inside a letter or too long for the
-- board; the first of two settings changes is dropped; a new board starts on
-- the day in UTC; or keeping a board's own days touches the earlier ones,
-- works for someone else, or works when nothing is waiting.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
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
  ('86000000-0000-4000-8000-00000000000a', 't86-owner@example.test', 'authenticated', 'authenticated'),
  ('86000000-0000-4000-8000-00000000000b', 't86-other@example.test', 'authenticated', 'authenticated');

create function pg_temp.new_board(p_uid text)
returns uuid language plpgsql as $$
declare device_id uuid;
begin
  select id into device_id from public.register_factory_device(p_uid, 't86-token');
  perform public.claim_device_for_user('86000000-0000-4000-8000-00000000000a', p_uid);
  return device_id;
end;
$$;

-- Every one of the last 168 days is done, so a lost day shows.
create function pg_temp.upload(p_uid text, p_revision integer, p_extra jsonb default '{}')
returns void language plpgsql as $$
declare week_start date := date_trunc('week', current_date)::date;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(p_uid, 't86-token', p_revision, week_start, current_date - week_start,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'weekly_target', 4) || p_extra,
    null, null, clock_timestamp(),
    jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('ff', 21)));
  reset role;
  perform pg_temp.sign_in('86000000-0000-4000-8000-00000000000a');
end;
$$;

create function pg_temp.ack(p_uid text, p_command uuid, p_status public.device_command_status, p_error text default null)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.ack_device_command(p_uid, 't86-token', p_command, p_status, p_error);
  reset role;
  perform pg_temp.sign_in('86000000-0000-4000-8000-00000000000a');
end;
$$;

create function pg_temp.waiting(p_device uuid, p_kind public.device_command_kind)
returns setof public.device_commands language sql as $$
  select * from public.device_commands
  where device_id = p_device and kind = p_kind and status = 'queued'
  order by requested_at desc;
$$;

create function pg_temp.era(p_device uuid)
returns public.board_habit_eras language sql as $$
  select eras.* from public.board_habit_eras eras
  join public.devices devices on devices.board_id = eras.board_id
  where devices.id = p_device and eras.history_era = public.device_active_history_era(p_device);
$$;

-- 1. S1: the receiving board has the higher revision.
select pg_temp.new_board('AO_T86_OLD') as old \gset
select pg_temp.new_board('AO_T86_NEW') as new \gset
select pg_temp.upload('AO_T86_OLD', 5);
select pg_temp.upload('AO_T86_NEW', 400);
select board_id as old_board from public.devices where id = :'old' \gset
select public.restore_owned_board_to_device_from_app(:'new', :'old_board') \gset
select pg_temp.assert(
  (select (payload ->> 'source_snapshot_revision')::bigint > 400 from pg_temp.waiting(:'new', 'restore_board_backup')),
  'a board with a higher revision refuses the restore');
select pg_temp.assert(
  (select payload -> 'day_log' ->> 'bits' = repeat('ff', 21) from pg_temp.waiting(:'new', 'restore_board_backup')),
  'the restore lost days');

-- 2. S3: a press the cloud had not seen. The board refuses, then reports it.
select pg_temp.new_board('AO_T86_RESET') as d \gset
select pg_temp.upload('AO_T86_RESET', 7);
select public.reset_device_history_from_app(:'d', 'Read', null, 3) \gset
select id as first from pg_temp.waiting(:'d', 'reset_history') \gset
select pg_temp.ack('AO_T86_RESET', :'first', 'failed', 'Runtime revision conflict.');
select pg_temp.assert((select count(*) = 0 from pg_temp.waiting(:'d', 'reset_history')), 'sent again with a revision known to be wrong');
select pg_temp.upload('AO_T86_RESET', 8);
select pg_temp.assert((select count(*) = 1 and max(payload ->> 'base_revision') = '8' and max(payload ->> 'name') = 'Read'
  from pg_temp.waiting(:'d', 'reset_history')), 'the reset was not sent again with the board''s revision');
-- The other order: the cloud already knows the newer revision when the board refuses.
select pg_temp.upload('AO_T86_RESET', 9);
select id as second from pg_temp.waiting(:'d', 'reset_history') \gset
select pg_temp.ack('AO_T86_RESET', :'second', 'failed', 'Runtime revision conflict.');
select id as third from pg_temp.waiting(:'d', 'reset_history') where payload ->> 'base_revision' = '9' \gset
select pg_temp.ack('AO_T86_RESET', :'third', 'applied');
select pg_temp.assert((select recovery_state = 'ready' from public.devices where id = :'d'), 'the board stayed locked');
select pg_temp.upload('AO_T86_RESET', 10);
select pg_temp.assert((select count(*) = 0 from pg_temp.waiting(:'d', 'reset_history')), 'a finished reset was sent again');

-- A board that never accepts it is not asked for ever.
select public.reset_device_history_from_app(:'d', 'Swim', null, 3) \gset
do $$
declare
  device uuid := (select id from public.devices where hardware_uid = 'AO_T86_RESET');
  command uuid;
begin
  for revision in 11..40 loop
    select id into command from pg_temp.waiting(device, 'reset_history');
    exit when command is null;
    perform pg_temp.ack('AO_T86_RESET', command, 'failed', 'Device state busy.');
    perform pg_temp.upload('AO_T86_RESET', revision);
  end loop;
  perform pg_temp.assert(command is null, 'the reset is sent without end');
end;
$$;

-- 3. S4: a board that was in an account before, then used without one.
select pg_temp.new_board('AO_T86_AGAIN') as d \gset
select board_id as first_board from public.devices where id = :'d' \gset
select pg_temp.upload('AO_T86_AGAIN', 1);
delete from public.device_memberships where device_id = :'d';
update public.devices set board_id = null where id = :'d';
select public.claim_device_for_user('86000000-0000-4000-8000-00000000000a', 'AO_T86_AGAIN') \gset
select pg_temp.assert(public.device_active_history_era(:'d') > 1, 'the test needs a board with an earlier account');
select pg_temp.upload('AO_T86_AGAIN', 1, jsonb_build_object('local_start_date', (current_date - 40)::text));
select pg_temp.assert((pg_temp.era(:'d')).habit_started_on_local = current_date - 40, 'the days before this account were locked');

-- 4. S5: names longer than the board can hold.
select pg_temp.assert(octet_length(public.clip_to_bytes(repeat('Ж', 40), 63)) = 62, 'a name was cut inside a letter');
select pg_temp.assert(public.clip_to_bytes('Read', 63) = 'Read', 'a short name changed');
select pg_temp.assert(public.clip_to_bytes(repeat('a', 62) || ' b', 63) = repeat('a', 62), 'a cut name ends in a space');
select public.queue_device_command(:'d', 'apply_device_settings', jsonb_build_object('name', repeat('Ж', 40))) \gset
select pg_temp.assert((select payload ->> 'name' = repeat('Ж', 31) from pg_temp.waiting(:'d', 'apply_device_settings')), 'the board gets a name it cuts itself');

-- 5. S6: two changes close together.
select public.queue_device_command(:'d', 'apply_device_settings', '{"brightness": 30, "palette_preset": "classic"}') \gset
select public.queue_device_command(:'d', 'apply_device_settings', '{"brightness": 40}') \gset
select pg_temp.assert((select count(*) = 1 from pg_temp.waiting(:'d', 'apply_device_settings')), 'the older change was left waiting');
select pg_temp.assert((select payload ->> 'palette_preset' = 'classic' and payload ->> 'brightness' = '40' and payload ? 'name'
  from pg_temp.waiting(:'d', 'apply_device_settings')), 'an earlier change was dropped');
update public.device_commands set status = 'applied' where device_id = :'d';
select public.queue_device_command(:'d', 'apply_device_settings', '{"brightness": 50}') \gset
select pg_temp.assert((select payload = '{"brightness": 50}' from pg_temp.waiting(:'d', 'apply_device_settings')), 'a change already on the board was sent again');

-- A goal from before a mode change does not come back after it.
update public.device_commands set status = 'applied' where device_id = :'d';
select public.queue_device_command(:'d', 'apply_device_settings', '{"weekly_target": 5, "weekly_target_effective_week_start": "2026-01-05", "name": "Read"}') \gset
select public.queue_device_command(:'d', 'apply_board_recipe', '{"recipe": {"id": "simple"}, "weekly_target": 5}') \gset
select public.queue_device_command(:'d', 'apply_device_settings', '{"brightness": 60}') \gset
select pg_temp.assert((select payload = '{"name": "Read", "brightness": 60}' from pg_temp.waiting(:'d', 'apply_device_settings')), 'an old goal would undo the mode change');

-- 6. A new board's first day. These two places never share a date with each other.
select pg_temp.new_board('AO_T86_WEST') as west \gset
update public.devices set timezone = 'Pacific/Honolulu' where id = :'west';
select pg_temp.assert((pg_temp.era(:'west')).habit_started_on_local = timezone('Pacific/Honolulu', now())::date, 'a board in the west starts on another day');
select pg_temp.new_board('AO_T86_EAST') as east \gset
update public.devices set timezone = 'Pacific/Kiritimati' where id = :'east';
select pg_temp.assert((pg_temp.era(:'east')).habit_started_on_local = timezone('Pacific/Kiritimati', now())::date, 'a board in the east starts on another day');
update public.boards set awaiting_first_snapshot = false where id = (select board_id from public.devices where id = :'east');
update public.devices set timezone = 'Pacific/Honolulu' where id = :'east';
select pg_temp.assert((pg_temp.era(:'east')).habit_started_on_local = timezone('Pacific/Kiritimati', now())::date, 'a later move changed the habit''s start');

-- 7. S2: reset, used without an account, added again.
select pg_temp.new_board('AO_T86_KEEP') as d \gset
select pg_temp.upload('AO_T86_KEEP', 3);
select board_id as b, public.device_active_history_era(:'d') as era_before from public.devices where id = :'d' \gset
select count(*) as days_before from public.device_day_states where device_id = :'d' \gset

do $$
begin
  perform public.keep_board_days_from_app((select id from public.devices where hardware_uid = 'AO_T86_KEEP'));
  raise exception 'TEST FAILED: worked on a board that waits for nothing';
exception when raise_exception then
  if sqlerrm like 'TEST FAILED%' then raise; end if;
end;
$$;

select public.claim_device_for_user('86000000-0000-4000-8000-00000000000a', 'AO_T86_KEEP', p_reset_epoch => 1) \gset
select pg_temp.assert((select recovery_state = 'recovering' from public.devices where id = :'d'), 'the test needs a board that waits for a restore');
select pg_temp.upload('AO_T86_KEEP', 2, jsonb_build_object('local_start_date', (current_date - 40)::text));
select pg_temp.upload('AO_T86_KEEP', 4);

select pg_temp.sign_in('86000000-0000-4000-8000-00000000000b');
do $$
begin
  perform public.keep_board_days_from_app((select id from public.devices where hardware_uid = 'AO_T86_KEEP'));
  raise exception 'TEST FAILED: someone else chose for this board';
exception when raise_exception then
  if sqlerrm like 'TEST FAILED%' then raise; end if;
end;
$$;

select pg_temp.sign_in('86000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.keep_board_days_from_app(:'d') as kept \gset
reset role;
select pg_temp.assert(:'kept'::jsonb ->> 'habit_started_on_local' = (current_date - 40)::text, 'the board''s own start was lost');
select pg_temp.assert((select recovery_state = 'ready' from public.devices where id = :'d'), 'the board stayed locked');
select pg_temp.assert((select count(*) = 1 from pg_temp.waiting(:'d', 'request_runtime_snapshot')), 'the board was not asked for its days');
select pg_temp.assert((select count(*) = 0 from pg_temp.waiting(:'d', 'restore_board_backup')), 'the old days were sent to the board');
select pg_temp.upload('AO_T86_KEEP', 4);
select pg_temp.assert((select count(*) = :days_before from public.device_day_states where device_id = :'d' and history_era = :era_before), 'the earlier days were changed');
select pg_temp.assert((select count(*) = 168 from public.device_day_states where device_id = :'d' and history_era = :era_before + 1 and is_done), 'the board''s own days did not arrive');
select pg_temp.assert((pg_temp.era(:'d')).recipe ->> 'id' = 'weekly_goal' and (pg_temp.era(:'d')).weekly_target = 4, 'the board''s mode was lost');
select pg_temp.assert((select count(*) = 0 from pg_temp.waiting(:'d', 'apply_board_recipe')), 'the board was sent another mode or start');

rollback;
