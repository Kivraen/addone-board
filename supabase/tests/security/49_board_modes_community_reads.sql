-- Board modes, community reads (20261216109000): list_community_boards and
-- get_community_person carry recipe_id, day_log and anchor_date so a Simple
-- board can be drawn, and nothing more.
--
-- Fails if: the three fields are missing or wrong; an old board does not
-- read as weekly_goal with no day log; the answers carry a device id,
-- hardware id, time zone or any other setting; a private board, a blocked
-- person's board or an anonymous caller gets a row; the Everyone page stops
-- counting against its rate limit; the internal row source becomes
-- executable by clients.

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

create function pg_temp.upload(p_uid text, p_token text, p_settings jsonb, p_week_targets jsonb default null, p_day_log jsonb default null)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => p_uid, p_device_auth_token => p_token, p_revision => 4,
    p_current_week_start => date_trunc('week', current_date)::date,
    p_today_row => (current_date - date_trunc('week', current_date)::date)::integer,
    p_board_days => (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    p_settings => p_settings, p_week_targets => p_week_targets, p_generated_at => now(), p_day_log => p_day_log);
  reset role;
end;
$$;

create function pg_temp.join_public(p_user uuid, p_handle text, p_device uuid, p_visibility public.board_visibility)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  perform public.join_community(p_handle, 'Person', true);
  if p_device is not null then
    perform public.set_board_visibility(p_device, p_visibility);
  end if;
  reset role;
end;
$$;

-- a: Simple board (recipe engine); c: old board; d: private board; v: viewer
insert into auth.users (id, email, aud, role) values
  ('49000000-0000-4000-8000-00000000000a', 't49-a@example.test', 'authenticated', 'authenticated'),
  ('49000000-0000-4000-8000-00000000000c', 't49-c@example.test', 'authenticated', 'authenticated'),
  ('49000000-0000-4000-8000-00000000000d', 't49-d@example.test', 'authenticated', 'authenticated'),
  ('49000000-0000-4000-8000-00000000000e', 't49-v@example.test', 'authenticated', 'authenticated');

select id as a_device from public.register_factory_device('AO_T49_000A', 't49-a') \gset
select id as c_device from public.register_factory_device('AO_T49_000C', 't49-c') \gset
select id as d_device from public.register_factory_device('AO_T49_000D', 't49-d') \gset
select public.claim_device_for_user('49000000-0000-4000-8000-00000000000a', 'AO_T49_000A') is not null as c1 \gset
select public.claim_device_for_user('49000000-0000-4000-8000-00000000000c', 'AO_T49_000C') is not null as c2 \gset
select public.claim_device_for_user('49000000-0000-4000-8000-00000000000d', 'AO_T49_000D') is not null as c3 \gset
select board_id as a_board from public.devices where id = :'a_device' \gset
select board_id as c_board from public.devices where id = :'c_device' \gset
select board_id as d_board from public.devices where id = :'d_device' \gset

select jsonb_build_object('end', current_date::text, 'n', 168, 'bits', '0f' || repeat('0', 40)) as day_log \gset
update public.board_habit_eras set recipe = public.board_recipe_for_id('simple'), habit_started_on_local = current_date - 12
where board_id = :'a_board';
select pg_temp.upload('AO_T49_000A', 't49-a',
  jsonb_build_object('name', 'Day one', 'timezone', 'Pacific/Chatham', 'weekly_target', 3, 'brightness', 41,
    'recipe', public.board_recipe_for_id('simple'), 'recipe_caps', 1, 'anchor_date', (current_date - 12)::text),
  (select jsonb_agg(0) from generate_series(1, 21)), :'day_log');
select pg_temp.upload('AO_T49_000C', 't49-c', '{"name":"Old","timezone":"Pacific/Chatham","weekly_target":2}'::jsonb);
select pg_temp.upload('AO_T49_000D', 't49-d',
  jsonb_build_object('name', 'Hidden', 'timezone', 'UTC', 'weekly_target', 3,
    'recipe', public.board_recipe_for_id('simple'), 'recipe_caps', 1, 'anchor_date', current_date::text),
  (select jsonb_agg(0) from generate_series(1, 21)), :'day_log');

select pg_temp.join_public('49000000-0000-4000-8000-00000000000a', 't49_a', :'a_device', 'public');
select pg_temp.join_public('49000000-0000-4000-8000-00000000000c', 't49_c', :'c_device', 'public');
select pg_temp.join_public('49000000-0000-4000-8000-00000000000d', 't49_d', :'d_device', 'private');
select pg_temp.join_public('49000000-0000-4000-8000-00000000000e', 't49_v', null, 'private');

-- ---------------------------------------------------------------------------
-- Everyone page
-- ---------------------------------------------------------------------------

select count(*) as actions_before from public.community_actions where user_id = '49000000-0000-4000-8000-00000000000e' and action = 'everyone_page' \gset
select pg_temp.sign_in('49000000-0000-4000-8000-00000000000e');
set local role authenticated;
create temp table t49_page as select * from public.list_community_boards();
select public.get_community_person('t49_a') as person_a \gset
select public.get_community_person('t49_d') as person_d \gset
reset role;

select pg_temp.assert(
  (select string_agg(attname, ',' order by attnum) from pg_attribute where attrelid = 't49_page'::regclass and attnum > 0)
    = 'board_id,owner_user_id,handle,display_name,avatar_url,habit_name,weekly_target,palette_preset,palette_custom,board_days,current_week_start,today_row,last_activity_at,is_following,recipe_id,day_log,anchor_date,is_new',
  'list_community_boards columns are not the C1 columns plus recipe_id, day_log, anchor_date, is_new'
);
select pg_temp.assert(
  (select recipe_id = 'simple' and day_log = (:'day_log')::jsonb and anchor_date = current_date - 12
   from t49_page where board_id = :'a_board'),
  'the Simple board does not read with its recipe, day log and anchor'
);
select pg_temp.assert(
  (select recipe_id = 'weekly_goal' and day_log is null and anchor_date is null from t49_page where board_id = :'c_board'),
  'an old board does not read as weekly_goal without a day log'
);
select pg_temp.assert(not exists (select 1 from t49_page where board_id = :'d_board'), 'a private board is on the Everyone page');
select pg_temp.assert(
  (select count(*) from public.community_actions where user_id = '49000000-0000-4000-8000-00000000000e' and action = 'everyone_page') = :actions_before + 1,
  'the Everyone page no longer counts against its rate limit'
);

-- Nothing of the device beyond what the board draws.
select (select jsonb_agg(to_jsonb(p))::text from t49_page p) || ' ' || :'person_a' as answers \gset
select pg_temp.assert(
  position(:'a_device' in :'answers') = 0 and position(:'c_device' in :'answers') = 0
  and position('AO_T49' in :'answers') = 0 and position('Chatham' in :'answers') = 0
  and position('recipe_caps' in :'answers') = 0 and position('brightness' in :'answers') = 0,
  'a community answer carries a device id, hardware id, time zone or setting'
);

-- ---------------------------------------------------------------------------
-- Person page
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  (:'person_a')::jsonb -> 'public_boards' -> 0 ->> 'recipe_id' = 'simple'
  and (:'person_a')::jsonb -> 'public_boards' -> 0 -> 'day_log' = (:'day_log')::jsonb
  and (:'person_a')::jsonb -> 'public_boards' -> 0 ->> 'anchor_date' = (current_date - 12)::text,
  'get_community_person does not carry the Simple board''s recipe, day log and anchor: ' || :'person_a'
);
select pg_temp.assert(
  coalesce(jsonb_array_length((:'person_d')::jsonb -> 'public_boards'), 0) = 0,
  'get_community_person shows a private board'
);

-- ---------------------------------------------------------------------------
-- Blocks and callers
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('49000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.block_user('49000000-0000-4000-8000-00000000000e') ->> 'status' as blocked \gset
reset role;
select pg_temp.sign_in('49000000-0000-4000-8000-00000000000e');
set local role authenticated;
select count(*) as blocked_rows from public.list_community_boards() where board_id = :'a_board' \gset
select public.get_community_person('t49_a') is null as blocked_person_hidden \gset
reset role;
select pg_temp.assert(:blocked_rows = 0 and :'blocked_person_hidden', 'a blocked person still reads the board');

select pg_temp.assert(
  not has_function_privilege('anon', 'public.list_community_boards(timestamptz, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.get_community_person(text)', 'execute')
  and has_function_privilege('authenticated', 'public.list_community_boards(timestamptz, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.community_public_board_rows(uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.community_public_board_rows(uuid[])', 'execute'),
  'community read grants changed'
);
select pg_temp.assert(
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('list_community_boards', 'community_public_board_rows')) = 2,
  'a community read function has more than one definition'
);

rollback;
