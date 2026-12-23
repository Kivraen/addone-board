-- Board modes. Only the board's owner chooses its mode.
--
-- Fails if: a viewer of the board, another signed-in user or anon can switch
-- the mode (update_active_habit_metadata_from_app or
-- reset_device_history_from_app), queue apply_board_recipe directly, or if a
-- board's own snapshot can change what the owner chose (it only changes what
-- the board confirms).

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
  ('45000000-0000-4000-8000-00000000000a', 't45-owner@example.test', 'authenticated', 'authenticated'),
  ('45000000-0000-4000-8000-00000000000b', 't45-viewer@example.test', 'authenticated', 'authenticated'),
  ('45000000-0000-4000-8000-00000000000c', 't45-stranger@example.test', 'authenticated', 'authenticated');

select id as device_id from public.register_factory_device('AO_T45_0001', 't45-token') \gset
select public.claim_device_for_user('45000000-0000-4000-8000-00000000000a', 'AO_T45_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'device_id', '45000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '45000000-0000-4000-8000-00000000000a', now());

-- The board has a recipe engine and is in Weekly goal.
select date_trunc('week', current_date)::date as week_start \gset
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T45_0001', p_device_auth_token => 't45-token', p_revision => 1,
  p_current_week_start => :'week_start', p_today_row => current_date - (:'week_start')::date,
  p_board_days => (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
  p_settings => jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'weekly_target', 3),
  p_week_targets => (select jsonb_agg(3) from generate_series(1, 21)),
  p_day_log => jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('0', 42))) \gset
reset role;

select set_config('t45.device', :'device_id', true) is not null as stored \gset
select (select count(*) from public.device_commands where device_id = :'device_id') as commands_before \gset

create function pg_temp.try_switches(p_label text)
returns text language plpgsql as $$
declare
  device uuid := current_setting('t45.device')::uuid;
  allowed text := '';
begin
  begin
    perform public.update_active_habit_metadata_from_app(device, 'Mine now', null, null, '{}'::jsonb);
    allowed := allowed || p_label || ' metadata to Simple, ';
  exception when others then null;
  end;
  begin
    perform public.update_active_habit_metadata_from_app(device, 'Mine now', null, 3, '{"recipe_id":"simple"}'::jsonb);
    allowed := allowed || p_label || ' metadata recipe_id, ';
  exception when others then null;
  end;
  begin
    perform public.reset_device_history_from_app(device, 'Mine now', null, null);
    allowed := allowed || p_label || ' new Simple habit, ';
  exception when others then null;
  end;
  begin
    perform public.queue_device_command(device, 'apply_board_recipe',
      jsonb_build_object('recipe', public.board_recipe_for_id('simple')));
    allowed := allowed || p_label || ' queue_device_command, ';
  exception when others then null;
  end;
  begin
    insert into public.device_commands (device_id, kind, payload)
    values (device, 'apply_board_recipe', jsonb_build_object('recipe', public.board_recipe_for_id('simple')));
    allowed := allowed || p_label || ' direct insert, ';
  exception when others then null;
  end;
  return allowed;
end;
$$;
grant execute on function pg_temp.try_switches(text) to anon, authenticated;

select pg_temp.sign_in('45000000-0000-4000-8000-00000000000b');
set local role authenticated;
select pg_temp.try_switches('viewer') as viewer_allowed \gset
reset role;

select pg_temp.sign_in('45000000-0000-4000-8000-00000000000c');
set local role authenticated;
select pg_temp.try_switches('stranger') as stranger_allowed \gset
reset role;

select pg_temp.sign_in(null);
set local role anon;
select pg_temp.try_switches('anon') as anon_allowed \gset
reset role;

select pg_temp.assert(
  :'viewer_allowed' || :'stranger_allowed' || :'anon_allowed' = '',
  'a non-owner could switch the mode: ' || :'viewer_allowed' || :'stranger_allowed' || :'anon_allowed'
);
select pg_temp.assert(
  (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = 'weekly_goal'
  and (select active_history_era from public.boards where id = :'board_id') = 1
  and (select name from public.devices where id = :'device_id') <> 'Mine now'
  and (select count(*) from public.device_commands where device_id = :'device_id') = :commands_before,
  'a refused non-owner call changed the board'
);

-- The board's own snapshot reports Simple: that is what the board is, not
-- what the owner chose.
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T45_0001', p_device_auth_token => 't45-token', p_revision => 2,
  p_current_week_start => :'week_start', p_today_row => current_date - (:'week_start')::date,
  p_board_days => (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
  p_settings => jsonb_build_object('recipe', public.board_recipe_for_id('simple'), 'recipe_caps', 1, 'weekly_target', 3),
  p_week_targets => (select jsonb_agg(0) from generate_series(1, 21)),
  p_day_log => jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('0', 42))) \gset
reset role;
select pg_temp.assert(
  (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = 'weekly_goal'
  and (select recipe_id from public.devices where id = :'device_id') = 'simple',
  'a board snapshot changed the owner''s chosen recipe'
);

-- The owner can.
select pg_temp.sign_in('45000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Day one', null, null, '{}'::jsonb) ->> 'recipe_id' as owner_recipe \gset
reset role;
select pg_temp.assert(
  :'owner_recipe' = 'simple'
  and (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = 'simple',
  'legitimate path broken: the owner cannot switch to Simple'
);

rollback;
