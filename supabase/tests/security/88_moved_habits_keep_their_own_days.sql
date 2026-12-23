-- Faults from the second opinion before the release (20261222200300).
--
-- Fails if: a board updated to a day log clears saved days it never had, or a
-- day cleared on purpose comes back; a share-code request becomes a community
-- follow without the owner's answer, or opens more than the board asked for;
-- a habit moved to another board shows or restores the other board's days or
-- settings, or leaves its own behind; or a new habit whose answer got lost is started
-- twice.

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
returns uuid language sql immutable as $$ select ('88000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

create function pg_temp.sign_in(p_user_id uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user_id::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user_id is null then 'anon' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user_id is null then '{"role":"anon"}' else json_build_object('sub', p_user_id, 'role', 'authenticated')::text end, true);
$$;

create function pg_temp.ask(p_letter text, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(pg_temp.u(p_letter));
  set local role authenticated;
  begin
    execute p_sql into result;
  exception when others then
    result := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.new_board(p_letter text, p_uid text)
returns uuid language plpgsql as $$
declare device_id uuid;
begin
  select id into device_id from public.register_factory_device(p_uid, p_uid || '-token');
  perform public.claim_device_for_user(pg_temp.u(p_letter), p_uid);
  return device_id;
end;
$$;

-- A board reports the days named by their age (0 is today). With p_log it has
-- 2.0 firmware and sends its 168-day log too.
create function pg_temp.upload(p_uid text, p_revision bigint, p_ages integer[], p_log boolean, p_name text default 'Habit')
returns void language plpgsql as $$
declare
  week_start date := date_trunc('week', current_date)::date;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(p_uid, p_uid || '-token', p_revision, week_start, current_date - week_start,
    (
      select jsonb_agg(days order by week)
      from (
        select week, jsonb_agg((current_date - (week_start - week * 7 + day)) = any(p_ages) order by day) as days
        from generate_series(0, 20) week cross join generate_series(0, 6) day
        group by week
      ) weeks
    ),
    jsonb_build_object('name', p_name, 'weekly_target', 3)
      || case when p_log then jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1) else '{}' end,
    null, null, clock_timestamp(),
    case when p_log then jsonb_build_object('end', current_date::text, 'n', 168, 'bits', (
      select string_agg(lpad(to_hex(value), 2, '0'), '' order by byte)
      from (
        select byte, sum(case when byte * 8 + bit = any(p_ages) then 1 << bit else 0 end)::integer as value
        from generate_series(0, 20) byte cross join generate_series(0, 7) bit
        group by byte
      ) bytes
    )) end);
  reset role;
end;
$$;

create function pg_temp.ack(p_uid text, p_command uuid, p_status public.device_command_status, p_error text default null)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.ack_device_command(p_uid, p_uid || '-token', p_command, p_status, p_error);
  reset role;
end;
$$;

-- Ages of the saved done days of the habit a device shows now.
create function pg_temp.saved(p_device uuid)
returns integer[] language sql as $$
  select coalesce(array_agg(current_date - local_date order by local_date desc), '{}')
  from public.device_day_states
  where device_id = p_device and is_done and history_era = public.device_active_history_era(p_device);
$$;

create function pg_temp.newest(p_device uuid, p_kind public.device_command_kind)
returns public.device_commands language sql as $$
  select * from public.device_commands
  where device_id = p_device and kind = p_kind
  order by requested_at desc, (status = 'queued') desc limit 1;
$$;

create function pg_temp.log_ages(p_log jsonb)
returns integer[] language sql as $$
  select coalesce(array_agg(age order by age), '{}')
  from generate_series(0, 167) age
  where public.day_log_says_done(p_log, (p_log ->> 'end')::date - age);
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't88-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c']) letter;
update public.profiles set display_name = 'Person ' || upper(right(user_id::text, 1))
where user_id::text like '88000000%';
update public.community_settings set community_enabled = true;

-- 1. E1. Days 155 and 160 are saved from 1.x and older than its grid.
select pg_temp.new_board('a', 'AO_T88_UPDATED') as d \gset
select pg_temp.upload('AO_T88_UPDATED', 1, array[2, 100], false);
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select :'d', public.device_active_history_era(:'d'), current_date - age, true, now() - interval '10 days', 'device'
from unnest(array[155, 160]) age;
select pg_temp.upload('AO_T88_UPDATED', 2, array[2, 100], true);
select pg_temp.assert(pg_temp.saved(:'d') = array[2, 100, 155, 160], 'the update cleared days the board never had');
select pg_temp.upload('AO_T88_UPDATED', 3, array[2], true);
select pg_temp.assert(pg_temp.saved(:'d') = array[2, 155, 160], 'a day cleared on the board came back, or older ones went');
-- One of them cleared in the app: the board has nothing to change, and it goes.
insert into public.device_commands (device_id, kind, payload, status, request_key)
values (:'d', 'apply_history_draft', jsonb_build_object('updates', jsonb_build_array(
  jsonb_build_object('local_date', (current_date - 155)::text, 'is_done', false))), 'applied', 't88-draft');
select pg_temp.upload('AO_T88_UPDATED', 4, array[2], true);
select pg_temp.assert(pg_temp.saved(:'d') = array[2, 160], 'a day cleared in the app came back');
-- One the board does hold, then clears.
select pg_temp.upload('AO_T88_UPDATED', 5, array[2, 158, 160], true);
select pg_temp.upload('AO_T88_UPDATED', 6, array[2, 160], true);
select pg_temp.assert(pg_temp.saved(:'d') = array[2, 160], 'an old day cleared on the board came back');

-- 2. E2. A's board is hidden. A asks for B's board by share code.
select pg_temp.new_board('b', 'AO_T88_ASKED') as asked \gset
select pg_temp.new_board('b', 'AO_T88_OTHER') as other \gset
select pg_temp.upload('AO_T88_ASKED', 1, array[1], false);
select pg_temp.upload('AO_T88_OTHER', 1, array[1], false);
select board_id as asked_board from public.devices where id = :'asked' \gset
select board_id as other_board from public.devices where id = :'other' \gset
select pg_temp.ask('a', $$select public.join_community('t88a', 'Person A', true)$$) \gset
select pg_temp.ask('b', $$select public.join_community('t88b', 'Person B', true)$$) \gset
select pg_temp.ask('a', format('select public.set_board_visibility(%L, ''private'')', :'d')) \gset
select pg_temp.ask('b', format('select public.set_board_visibility(%L, ''private'')', :'asked')) \gset
select pg_temp.ask('b', format('select public.set_board_visibility(%L, ''private'')', :'other')) \gset
select pg_temp.ask('b', format('select code from public.rotate_device_share_code(%L)', :'asked')) as code \gset
select pg_temp.ask('a', format('select status from public.request_device_view_access(%L)', :'code')) as status \gset
select pg_temp.assert(:'status' = 'pending' and exists (
  select 1 from public.follow_requests where requester_user_id = pg_temp.u('a') and legacy_board_id = :'asked_board'
), 'the test needs a waiting share-code request');
select pg_temp.ask('b', format('select public.set_board_visibility(%L, ''public'')', :'other')) \gset
select pg_temp.ask('b', format('select public.set_board_visibility(%L, ''public'')', :'asked')) \gset
select pg_temp.assert(not exists (select 1 from public.board_follows where follower_user_id = pg_temp.u('a')), 'showing a board answered a share-code request');
select pg_temp.assert(exists (select 1 from public.follow_requests where requester_user_id = pg_temp.u('a')), 'the share-code request is gone');
select pg_temp.assert(pg_temp.ask('b', 'select count(*) from public.list_follower_boards()') = '0', 'the owner sees the hidden board of someone who only asked');
select pg_temp.ask('b', format('select public.approve_follow_request(%L)', pg_temp.u('a'))) as approved \gset
select pg_temp.assert(
  (select array_agg(board_id || source) = array[:'asked_board' || 'legacy'] from public.board_follows where follower_user_id = pg_temp.u('a')),
  'approving a share-code request opened something else: ' || :'approved');
select pg_temp.assert(pg_temp.ask('b', 'select count(*) from public.list_follower_boards()') = '0', 'the owner sees the hidden board of a share-code follower');
-- C asks for a board that B then removes. B's next shown board is not for C.
select pg_temp.new_board('b', 'AO_T88_GONE') as gone \gset
select pg_temp.new_board('b', 'AO_T88_NEXT') as next \gset
select pg_temp.ask('b', format('select public.set_board_visibility(%L, ''private'')', :'next')) \gset
select pg_temp.ask('c', $$select public.join_community('t88c', 'Person C', true)$$) \gset
select pg_temp.ask('b', format('select code from public.rotate_device_share_code(%L)', :'gone')) as code \gset
select pg_temp.ask('c', format('select status from public.request_device_view_access(%L)', :'code')) as status \gset
select pg_temp.assert(exists (select 1 from public.follow_requests where requester_user_id = pg_temp.u('c')), 'the test needs a second share-code request');
select pg_temp.ask('b', format('select public.remove_device_from_account_from_app(%L, gen_random_uuid(), true)', :'gone')) \gset
select pg_temp.sign_in(null);
select (public.report_device_factory_reset('AO_T88_GONE', 'AO_T88_GONE-token', 1)) is null as reported \gset
select pg_temp.assert((select account_removal_state = 'removed' from public.devices where id = :'gone'), 'the test needs a removed board');
select pg_temp.ask('b', format('select public.set_board_visibility(%L, ''public'')', :'next')) \gset
select pg_temp.assert(
  not exists (select 1 from public.follow_requests where requester_user_id = pg_temp.u('c'))
  and not exists (select 1 from public.board_follows where follower_user_id = pg_temp.u('c')),
  'a share-code request for a removed board became a community follow');
-- A request without its board must not turn into a request for the person.
insert into public.follow_requests (requester_user_id, owner_user_id, legacy_board_id) values (pg_temp.u('c'), pg_temp.u('b'), :'other_board');
update public.devices set board_id = null where id = :'other';
delete from public.boards where id = :'other_board';
select pg_temp.assert(not exists (select 1 from public.follow_requests where requester_user_id = pg_temp.u('c')), 'a request stayed without its board');

-- 3. E3. C's habit with days 3, 30 and 200, an earlier habit with day 220, and
-- a friend. The other board has days of its own under the same numbers.
select pg_temp.new_board('c', 'AO_T88_FROM') as source \gset
select pg_temp.new_board('c', 'AO_T88_TO') as target \gset
select pg_temp.upload('AO_T88_FROM', 1, array[9], false);
select pg_temp.upload('AO_T88_TO', 1, array[5, 6, 7], true);
select pg_temp.ask('c', format('select public.reset_device_history_from_app(%L, ''Read'', null, 3)', :'source')) \gset
select pg_temp.ack('AO_T88_FROM', (pg_temp.newest(:'source', 'reset_history')).id, 'applied');
select pg_temp.ask('c', format('select public.reset_device_history_from_app(%L, ''Swim'', null, 3)', :'target')) \gset
select pg_temp.ack('AO_T88_TO', (pg_temp.newest(:'target', 'reset_history')).id, 'applied');
select pg_temp.upload('AO_T88_FROM', 2, array[3, 30], false, 'Read');
select pg_temp.upload('AO_T88_TO', 2, array[5, 6], true, 'Swim');
select board_id as habit from public.devices where id = :'source' \gset
select public.device_active_history_era(:'source') as era \gset
select pg_temp.assert(:'era'::integer = public.device_active_history_era(:'target'), 'the test needs two habits with one number');
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from) values
  (:'source', :era, current_date - 200, true, now(), 'device'),
  (:'source', :era - 1, current_date - 220, true, now(), 'device'),
  (:'target', :era, current_date - 210, true, now(), 'device');
insert into public.board_weekly_target_changes (board_id, history_era, effective_week_start, weekly_target)
values (:'habit', :era, current_date - 70, 5) on conflict do nothing;
insert into public.board_follows (follower_user_id, board_id, source) values (pg_temp.u('b'), :'habit', 'legacy');
select count(*) as backups from public.board_backups where board_id = :'habit' \gset

select pg_temp.ask('c', format('select public.restore_owned_board_to_device_from_app(%L, %L)', :'target', :'habit')) as moved \gset
select pg_temp.assert(:'moved' like '%command_id%', 'the move failed: ' || :'moved');
select payload as first_try, id as command from pg_temp.newest(:'target', 'restore_board_backup') \gset
select pg_temp.assert(pg_temp.log_ages(:'first_try'::jsonb -> 'day_log') = array[3, 30], 'the move sends other days');
select pg_temp.assert(pg_temp.saved(:'target') = array[3, 30, 200], 'the habit left days behind, or found others');
select pg_temp.assert(
  pg_temp.ask('b', format('select string_agg((current_date - local_date)::text, '','' order by local_date desc) from public.device_day_states where device_id = %L and is_done', :'target')) = '3,30,200',
  'a friend of the habit reads the other board''s days');
select pg_temp.assert(pg_temp.ask('b', format('select count(*) from public.device_runtime_snapshots where device_id = %L', :'target')) = '0', 'a friend reads the other board''s snapshots');
-- The board reports its own days while it waits, then refuses.
select pg_temp.upload('AO_T88_TO', 3, array[5, 6], true, 'Swim');
select pg_temp.assert(pg_temp.ask('b', format('select count(*) from public.device_runtime_snapshots where device_id = %L', :'target')) = '0', 'a friend reads the other board''s days while it waits');
select pg_temp.ack('AO_T88_TO', :'command', 'failed', 'Device state busy.');
select pg_temp.ask('c', format('select public.restore_current_board_to_device_from_app(%L)', :'target')) \gset
select payload as second_try, id as command from pg_temp.newest(:'target', 'restore_board_backup') \gset
select pg_temp.assert(:'command' <> (:'moved'::jsonb ->> 'command_id'), 'the test needs a second try');
select pg_temp.assert(
  (:'second_try'::jsonb - 'source_snapshot_revision') = (:'first_try'::jsonb - 'source_snapshot_revision'),
  'the second try sends something else');
select pg_temp.ack('AO_T88_TO', :'command', 'applied');
select (:'second_try'::jsonb ->> 'source_snapshot_revision')::bigint + 1 as revision \gset
select pg_temp.assert(pg_temp.ask('b', format('select count(*) from public.device_runtime_snapshots where device_id = %L', :'target')) = '0', 'a friend reads the other board''s days between the move and the next snapshot');
select pg_temp.upload('AO_T88_TO', :revision, array[0, 3, 30], true, 'Read');
select pg_temp.assert(pg_temp.saved(:'target') = array[0, 3, 30, 200], 'the moved habit does not go on');
select pg_temp.assert(pg_temp.ask('b', format('select count(*) from public.device_runtime_snapshots where device_id = %L', :'target')) = '1', 'a friend does not see the moved habit');
-- Commands are deleted after a week.
delete from public.device_commands where device_id = :'target' and status <> 'queued';
select pg_temp.assert(pg_temp.ask('b', format('select count(*) from public.device_runtime_snapshots where device_id = %L', :'target')) = '1', 'a friend reads the other board''s days once the command is deleted');
-- Everything of the habit came along once, its earlier habit too.
select pg_temp.assert(
  (select count(*) = 2 and count(*) filter (where ended_at is null) = 1 from public.board_habit_eras where board_id = :'habit')
  and exists (
    select 1 from public.board_habit_eras eras join public.device_day_states states using (history_era)
    where eras.board_id = :'habit' and eras.ended_at is not null and states.device_id = :'target' and states.local_date = current_date - 220
  )
  and (select weekly_target = 5 from public.board_weekly_target_changes where board_id = :'habit' and effective_week_start = current_date - 70
        and history_era = public.device_active_history_era(:'target'))
  and (select count(*) >= :backups from public.board_backups where board_id = :'habit')
  and not exists (select 1 from public.device_day_states where device_id = :'source'),
  'the habit''s goals, backups or earlier habit did not come along');

-- Back again from a saved copy, onto the board it came from.
select pg_temp.sign_in(null);
delete from public.device_memberships where device_id = :'source';
select public.claim_device_for_user(pg_temp.u('c'), 'AO_T88_FROM') is null as claimed \gset
select id as backup from public.board_backups where board_id = :'habit' and history_era = public.device_active_history_era(:'target') order by backed_up_at desc limit 1 \gset
select pg_temp.ask('c', format('select public.restore_board_backup_to_device(%L, %L)', :'backup', :'source')) as back \gset
select pg_temp.assert(:'back' like '%command_id%', 'the saved copy failed: ' || :'back');
select pg_temp.assert(pg_temp.saved(:'source') = array[0, 3, 30, 200], 'a saved copy leaves days behind');
select pg_temp.assert(
  ((pg_temp.newest(:'source', 'restore_board_backup')).payload ->> 'history_era')::integer = public.device_active_history_era(:'source'),
  'a saved copy names another habit');

-- 4. E4. The board started the new habit, its answer got lost, it was pressed.
select pg_temp.new_board('c', 'AO_T88_LOST') as d \gset
select pg_temp.upload('AO_T88_LOST', 4, array[1, 2, 160], true);
select pg_temp.ask('c', format('select public.reset_device_history_from_app(%L, ''Swim'', null, 3)', :'d')) \gset
select id as command from pg_temp.newest(:'d', 'reset_history') \gset
select pg_temp.upload('AO_T88_LOST', 6, array[0], true, 'Swim');
select pg_temp.ack('AO_T88_LOST', :'command', 'failed', 'Runtime revision conflict.');
select pg_temp.assert(
  (select count(*) = 1 from public.device_commands where device_id = :'d' and kind = 'reset_history')
  and (select recovery_state = 'ready' from public.devices where id = :'d')
  and (pg_temp.newest(:'d', 'request_runtime_snapshot')).status = 'queued',
  'a new habit was started twice');
select pg_temp.upload('AO_T88_LOST', 6, array[0], true, 'Swim');
select pg_temp.assert(pg_temp.saved(:'d') = array[0], 'the first press on the new habit is gone');
-- The answer comes before the board's next snapshot. (One transaction has one
-- time, so earlier commands are moved back.)
update public.device_commands set requested_at = requested_at - interval '1 minute' where device_id = :'d';
select pg_temp.ask('c', format('select public.reset_device_history_from_app(%L, ''Run'', null, 3)', :'d')) \gset
select pg_temp.ack('AO_T88_LOST', (pg_temp.newest(:'d', 'reset_history')).id, 'failed', 'Runtime revision conflict.');
select pg_temp.assert((select recovery_state = 'recovering' from public.devices where id = :'d'), 'settled before the board said anything');
select pg_temp.upload('AO_T88_LOST', 8, array[]::integer[], true, 'Run');
select pg_temp.assert((select recovery_state = 'ready' from public.devices where id = :'d'), 'the board stayed locked');
-- An old day only the log still holds: the reset did not run.
select pg_temp.upload('AO_T88_LOST', 9, array[160], true, 'Run');
update public.device_commands set requested_at = requested_at - interval '1 minute' where device_id = :'d';
select pg_temp.ask('c', format('select public.reset_device_history_from_app(%L, ''Row'', null, 3)', :'d')) \gset
select pg_temp.ack('AO_T88_LOST', (pg_temp.newest(:'d', 'reset_history')).id, 'failed', 'Runtime revision conflict.');
select pg_temp.upload('AO_T88_LOST', 10, array[0, 160], true, 'Row');
select pg_temp.assert(
  (select recovery_state = 'recovering' from public.devices where id = :'d')
  and (pg_temp.newest(:'d', 'reset_history')).status = 'queued',
  'a reset that did not run was taken as done');

rollback;
