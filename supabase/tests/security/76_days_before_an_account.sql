-- Days recorded before an account (20261222100300).
--
-- Fails if: the first snapshot after a claim does not move the habit's start
-- back to the day the board began, or loses the days before the claim; it
-- replaces a mode the owner chose in the app; it sends the board a mode it
-- did not ask for; a later snapshot, a bad date or a board that was already
-- in an account can move the start; or the start goes further back than the
-- day log.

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
  ('76000000-0000-4000-8000-00000000000a', 't76-owner@example.test', 'authenticated', 'authenticated');

-- New boards start in Simple, so a board in Weekly goal differs from it.
update public.device_identity_settings set default_recipe_for_new_boards = 'simple';

create function pg_temp.new_board(p_uid text)
returns uuid language plpgsql as $$
declare device_id uuid;
begin
  select id into device_id from public.register_factory_device(p_uid, 't76-token');
  perform public.claim_device_for_user('76000000-0000-4000-8000-00000000000a', p_uid);
  return device_id;
end;
$$;

-- Every one of the last 168 days is done, so a lost day shows.
create function pg_temp.upload(p_uid text, p_revision integer, p_start text, p_recipe text default 'weekly_goal', p_goal integer default 4)
returns void language plpgsql as $$
declare week_start date := date_trunc('week', current_date)::date;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(p_uid, 't76-token', p_revision, week_start, current_date - week_start,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    jsonb_build_object('recipe', public.board_recipe_for_id(p_recipe), 'recipe_caps', 1, 'weekly_target', p_goal)
      || jsonb_strip_nulls(jsonb_build_object('local_start_date', p_start,
        'anchor_date', case when p_start ~ '^\d{4}-\d\d-\d\d$' then p_start end)),
    null, null, now(),
    jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('ff', 21)));
  reset role;
end;
$$;

create function pg_temp.era(p_uid text)
returns public.board_habit_eras language sql as $$
  select eras.* from public.board_habit_eras eras
  join public.devices devices on devices.board_id = eras.board_id
  where devices.hardware_uid = p_uid and eras.history_era = 1;
$$;

create function pg_temp.recipe_commands(p_uid text)
returns integer language sql as $$
  select count(*)::integer from public.device_commands commands
  join public.devices devices on devices.id = commands.device_id
  where devices.hardware_uid = p_uid and commands.kind = 'apply_board_recipe';
$$;

-- 1. Used for 30 days in Weekly goal (4), then added to an account.
select pg_temp.new_board('AO_T76_0001') as a \gset
select pg_temp.assert((pg_temp.era('AO_T76_0001')).recipe ->> 'id' = 'simple', 'setup: a new board does not start in Simple');
select pg_temp.upload('AO_T76_0001', 1, (current_date - 30)::text);
select pg_temp.assert((pg_temp.era('AO_T76_0001')).habit_started_on_local = current_date - 30, 'the start did not move back');
select pg_temp.assert((pg_temp.era('AO_T76_0001')).recipe ->> 'id' = 'weekly_goal', 'the board''s mode was not taken over');
select pg_temp.assert((pg_temp.era('AO_T76_0001')).weekly_target = 4, 'the board''s goal was not taken over');
select pg_temp.assert(pg_temp.recipe_commands('AO_T76_0001') = 0, 'the board was sent a mode nobody chose');
select pg_temp.assert(
  (select count(*) = 31 from public.device_day_states
   where device_id = :'a' and is_done and local_date between current_date - 30 and current_date),
  'days before the claim were lost');

-- 2. Later snapshots never move it.
select pg_temp.upload('AO_T76_0001', 2, (current_date - 90)::text, 'simple');
select pg_temp.assert((pg_temp.era('AO_T76_0001')).habit_started_on_local = current_date - 30, 'a later snapshot moved the start');
select pg_temp.assert((pg_temp.era('AO_T76_0001')).recipe ->> 'id' = 'weekly_goal', 'a later snapshot changed the mode');

-- 3. The owner chose Simple in the app first, which is also the default.
select pg_temp.new_board('AO_T76_0002') as b \gset
update public.devices set recipe_engine = 1 where id = :'b';
select pg_temp.sign_in('76000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'b', 'Run', null, null, '{}'::jsonb) ->> 'recipe_id' as chosen \gset
reset role;
select pg_temp.upload('AO_T76_0002', 1, (current_date - 10)::text);
select pg_temp.assert((pg_temp.era('AO_T76_0002')).recipe ->> 'id' = 'simple', 'the owner''s choice was replaced');
select pg_temp.assert((pg_temp.era('AO_T76_0002')).habit_started_on_local = current_date - 10, 'the start did not move when the owner chose the mode');
select pg_temp.assert(pg_temp.recipe_commands('AO_T76_0002') = 1, 'the owner''s choice was not sent to the board');

-- 4. Older than the day log, in the future, and not a date.
select pg_temp.new_board('AO_T76_0003') \gset
select pg_temp.upload('AO_T76_0003', 1, (current_date - 400)::text);
select pg_temp.assert((pg_temp.era('AO_T76_0003')).habit_started_on_local = current_date - 167, 'the start went further back than the day log');
select pg_temp.new_board('AO_T76_0004') \gset
select (pg_temp.era('AO_T76_0004')).habit_started_on_local as before \gset
select pg_temp.upload('AO_T76_0004', 1, (current_date + 5)::text);
select pg_temp.assert((pg_temp.era('AO_T76_0004')).habit_started_on_local = :'before', 'a date after the claim moved the start');
select pg_temp.new_board('AO_T76_0005') \gset
select pg_temp.upload('AO_T76_0005', 1, 'yesterday-ish');
select pg_temp.assert((select last_runtime_revision = 1 from public.devices where hardware_uid = 'AO_T76_0005'), 'a bad date stopped the snapshot');

-- 5. A first snapshot without the date closes the window.
select pg_temp.new_board('AO_T76_0006') \gset
select (pg_temp.era('AO_T76_0006')).habit_started_on_local as before \gset
select pg_temp.upload('AO_T76_0006', 1, null);
select pg_temp.upload('AO_T76_0006', 2, (current_date - 50)::text);
select pg_temp.assert((pg_temp.era('AO_T76_0006')).habit_started_on_local = :'before', 'the date was taken after the first snapshot');

-- 6. A board made before this migration, and one being restored.
select pg_temp.new_board('AO_T76_0007') as g \gset
update public.boards set awaiting_first_snapshot = false where id = (select board_id from public.devices where id = :'g');
select pg_temp.upload('AO_T76_0007', 1, (current_date - 50)::text);
select pg_temp.assert((pg_temp.era('AO_T76_0007')).habit_started_on_local > current_date - 50, 'a board already in an account moved its start');
select pg_temp.new_board('AO_T76_0008') as h \gset
update public.devices set recovery_state = 'recovering' where id = :'h';
select pg_temp.upload('AO_T76_0008', 1, (current_date - 50)::text);
select pg_temp.assert((pg_temp.era('AO_T76_0008')).habit_started_on_local > current_date - 50, 'a board being restored moved its start');

rollback;
