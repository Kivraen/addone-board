-- Days done before a board's log (20270121100000).
--
-- Fails if: a board is told a wrong number of the days before its log, or one of an earlier habit; a
-- board that already has the right one, or more than is stored here, or older firmware, is told anything; a date that doesn't exist stops it for the other boards; it is repeated within a
-- day; an owner's choice of art takes it along or cancels it; people can start it.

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

insert into auth.users (id, email, aud, role)
values ('99000000-0000-4000-8000-00000000000a', 't99-a@example.test', 'authenticated', 'authenticated');

create function pg_temp.report(p_uid text, p_revision integer, p_settings jsonb)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => p_uid, p_device_auth_token => p_uid || '-token', p_revision => p_revision,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    p_settings => '{"name":"Habit","timezone":"UTC","weekly_target":3}'::jsonb || p_settings,
    p_generated_at => now());
  reset role;
  update public.devices set last_seen_at = now() where hardware_uid = p_uid;
end;
$$;

create function pg_temp.id_of(p_uid text)
returns uuid language sql stable security definer as $$ select id from public.devices where hardware_uid = p_uid; $$;

create function pg_temp.told(p_uid text)
returns setof jsonb language sql stable as $$
  select commands.payload from public.device_commands commands
  where commands.device_id = pg_temp.id_of(p_uid) and commands.payload ? 'older' and commands.status = 'queued';
$$;

-- A new board, one that already knows, one that did more days before it had an account, one with a date that doesn't exist, and one with older firmware. Each has 300 days done, one missed,
-- and 40 of a habit before this one.
do $$
declare
  uid text;
begin
  foreach uid in array array['AO_T99_NEW', 'AO_T99_KNOWS', 'AO_T99_MORE', 'AO_T99_ODD', 'AO_T99_OLD'] loop
    perform public.register_factory_device(uid, uid || '-token');
    perform public.claim_device_for_user('99000000-0000-4000-8000-00000000000a', uid);
    perform pg_temp.report(uid, 4, case uid
      when 'AO_T99_ODD' then '{"art_caps":3,"art":{"older":{"before":"2026-02-31","days":0}}}'::jsonb
      when 'AO_T99_OLD' then '{"art_caps":2,"art":{"show":"off"}}'::jsonb
      else jsonb_build_object('art_caps', 3, 'art', jsonb_build_object('older', jsonb_build_object(
        'before', current_date - 200, 'days', case uid when 'AO_T99_KNOWS' then 299 when 'AO_T99_MORE' then 900 else 0 end))) end);
    insert into public.device_day_states (device_id, local_date, is_done, effective_at, updated_from, history_era)
    select pg_temp.id_of(uid), current_date - day, day <> 250, now(), 'device', case when day > 500 then era + 1 else era end
    from (select coalesce(boards.active_history_era, 1) as era from public.devices devices
      left join public.boards boards on boards.id = devices.board_id where devices.hardware_uid = uid) habit,
      generate_series(1, 540) day
    on conflict (device_id, history_era, local_date) do update set is_done = excluded.is_done;
  end loop;
end;
$$;

select pg_temp.assert(not has_function_privilege('authenticated', 'public.send_days_before_the_log()', 'execute')
  and not has_function_privilege('anon', 'public.send_days_before_the_log()', 'execute'), 'people can start the job');
select pg_temp.assert(public.send_days_before_the_log() = 1, 'not exactly one board is told');
select pg_temp.assert((select array_agg(payload) from pg_temp.told('AO_T99_NEW') payload)
  = array[jsonb_build_object('older', jsonb_build_object('before', current_date - 200, 'days', 299))], 'the number of days is wrong');
select pg_temp.assert(public.send_days_before_the_log() = 0, 'it is sent again at once');

-- The owner chooses art while it waits.
select pg_temp.sign_in('99000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.send_board_art_from_app(pg_temp.id_of('AO_T99_NEW'), '{"show":"number"}');
reset role;
select pg_temp.assert((select count(*) = 1 from pg_temp.told('AO_T99_NEW')), 'a choice of art takes it along or cancels it');

-- A day later the board still doesn't know.
update public.device_commands set requested_at = now() - interval '25 hours' where payload ? 'older';
select pg_temp.assert(public.send_days_before_the_log() = 1, 'it is never sent again');

rollback;
