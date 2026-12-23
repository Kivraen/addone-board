-- Community second review (board modes gap in 20261216103000). A switch of
-- mode from the app (update_active_habit_metadata_from_app) sends the
-- board an anchor_date no later than the board's own today, as the
-- snapshot reconciliation does: a board whose today is behind the server's
-- (time zone, day reset) refuses an anchor in its future.
--
-- Fails if: the apply_board_recipe command (or the answer) carries the
-- unclamped habit start when it is after the board's today, or a clamped
-- one when the habit start is not after it.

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
  ('62000000-0000-4000-8000-00000000000a', 't62-owner@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T62_0001', 't62-token') \gset
select public.claim_device_for_user('62000000-0000-4000-8000-00000000000a', 'AO_T62_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset

-- The board's today is yesterday; the habit starts today (server date).
select (current_date - 1) as board_today, date_trunc('week', current_date - 1)::date as week_start,
       ((current_date - 1) - date_trunc('week', current_date - 1)::date) as today_row \gset
update public.board_habit_eras set habit_started_on_local = current_date, started_at = now()
where board_id = :'board_id' and history_era = 1;

select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) as board_days from generate_series(1, 21) \gset
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T62_0001', p_device_auth_token => 't62-token', p_revision => 3,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => jsonb_build_object('name', 'Habit', 'timezone', 'UTC', 'weekly_target', 3,
    'recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'anchor_date', :'board_today'),
  p_week_targets => (select jsonb_agg(3) from generate_series(1, 21))) \gset
reset role;
delete from public.device_commands where device_id = :'device_id';

select pg_temp.sign_in('62000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Habit', null, null, '{}'::jsonb) as to_simple \gset
reset role;

select payload ->> 'anchor_date' as sent_anchor from public.device_commands
where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued' \gset
select pg_temp.assert(:'sent_anchor' = (:'board_today')::text,
  format('the switch sent anchor %s to a board whose today is %s (answer %s)', :'sent_anchor', :'board_today', :'to_simple'));

-- When the board's today is not behind, the stored start is sent as is.
delete from public.device_commands where device_id = :'device_id';
update public.board_habit_eras set habit_started_on_local = current_date - 10 where board_id = :'board_id' and history_era = 1;
select pg_temp.sign_in('62000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Habit', null, 4, '{"recipe_id": "weekly_goal"}'::jsonb) as to_weekly \gset
reset role;
select payload ->> 'anchor_date' as sent_anchor2 from public.device_commands
where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued' \gset
select pg_temp.assert(:'sent_anchor2' = (current_date - 10)::text,
  format('the switch changed an anchor that was not ahead of the board: %s', :'sent_anchor2'));

rollback;
