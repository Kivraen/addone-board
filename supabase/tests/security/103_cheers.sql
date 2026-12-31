-- Cheers (20261228100000, 20261231140000).
--
-- Fails if: a cheer for one board closes or lights up the person's other one;
-- the picture isn't the board as it is, or the board would refuse it;
-- somebody cheers a person they don't follow, or one day twice; a board plays
-- more than once an hour, at night, against its switch, for a hidden board or a
-- blocked person; a cheer that couldn't be played is lost or never ends; four
-- friends share a color; or anybody but the person cheered sees who did it.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- The picture
-- ---------------------------------------------------------------------------

\set pictures `cat /fixtures/board-layout/pictures.json`
\set cells `cat /fixtures/board-layout/cells.json`
\set weeks `cat /fixtures/board-layout/week-status.json`

select pg_temp.assert(count(*) > 3 and bool_and(
  public.board_lights(entry -> 'input' ->> 'recipe', (entry -> 'input' ->> 'anchor')::date, entry -> 'input' -> 'day_log', entry -> 'input' -> 'week_targets')
  = translate((select string_agg(line, '' order by place) from jsonb_array_elements_text(entry -> 'expected' -> 'rows') with ordinality as lines (line, place)), '.#SF', '0123')
), 'a board is drawn differently here') from jsonb_array_elements(:'pictures'::jsonb -> 'cases') entry;

select pg_temp.assert(count(*) > 3 and bool_and(
  public.board_light_of_day(entry -> 'input' ->> 'recipe', (entry -> 'input' ->> 'anchor')::date, (entry -> 'input' ->> 'today')::date, (entry -> 'input' ->> 'day')::date)
  is not distinct from case when (entry -> 'expected' ->> 'drawn')::boolean then (entry -> 'expected' ->> 'row')::integer * 21 + (entry -> 'expected' ->> 'col')::integer end
), 'a day is on another light here') from jsonb_array_elements(:'cells'::jsonb -> 'cases') entry;

-- One week each: the era is a run of days up to Sunday, which is how boards know it.
create function pg_temp.week_status(p_done integer, p_era integer, p_target integer, p_current boolean)
returns integer language sql as $$
  with dates as (
    select date '2026-06-08' as monday, date '2026-06-08' + case when p_current then 6 else 13 end as today
  ), log as (
    select jsonb_build_object('end', today::text, 'n', 168, 'bits', (
      select string_agg(lpad(to_hex(value), 2, '0'), '' order by byte) from (
        select back / 8 as byte, sum(case when today - back between monday and monday + 6 and p_done & (1 << (today - back - monday)) <> 0 then 1 << (back % 8) else 0 end)::integer as value
        from generate_series(0, 167) back group by 1
      ) bytes
    )) as day_log, monday from dates
  )
  select case substr(public.board_lights('weekly_goal',
    (select log.monday + coalesce(min(day), 7) from generate_series(0, 6) day where p_era & (1 << day) <> 0),
    log.day_log, (select jsonb_agg(p_target) from generate_series(1, 21))), 148 + case when p_current then 0 else 1 end, 1)
    when '2' then 1 when '3' then 0 else -1 end
  from log;
$$;
select pg_temp.assert(count(*) > 3 and bool_and(
  pg_temp.week_status((entry -> 'input' ->> 'done_mask')::integer, (entry -> 'input' ->> 'in_era_mask')::integer, (entry -> 'input' ->> 'target')::integer, (entry -> 'input' ->> 'current_week')::boolean)
  = (entry -> 'expected' ->> 'status')::integer
), 'a week is judged differently here') from jsonb_array_elements(:'weeks'::jsonb -> 'cases') entry;

-- The cheers: byte by byte as the app draws them (tests/cheer-picture.test.mjs).
\set pieces `cat /fixtures/cheers/pieces.json`
create temporary table drawn as
select entry ->> 'name' as name, entry -> 'expected' ->> 'data' as expected, public.cheer_piece(
  entry -> 'input' ->> 'kind', entry -> 'input' ->> 'board',
  array(select jsonb_array_elements_text(entry -> 'input' -> 'colors')),
  array(select jsonb_array_elements_text(entry -> 'input' -> 'lights')::integer),
  array(select jsonb_array_elements_text(entry -> 'input' -> 'friends')::integer),
  p_seed => (entry -> 'input' ->> 'seed')::integer) as data
from jsonb_array_elements(:'pieces'::jsonb -> 'cases') entry;
select pg_temp.assert((select count(*) > 7 and bool_and(public.board_art_data_is_valid(data)) from drawn), 'the board would refuse a cheer');
select pg_temp.assert((select bool_and(data = expected) from drawn), 'drawn differently here: ' || coalesce((select string_agg(name, '; ') from drawn where data <> expected), ''));

create function pg_temp.light(p_piece text, p_picture integer, p_light integer)
returns integer language sql immutable as $$
  select case when p_light % 2 = 0 then pair >> 4 else pair & 15 end
  from (select get_byte(decode(rpad(translate(p_piece, '-_', '+/'), (length(p_piece) + 3) / 4 * 4, '='), 'base64'), 53 + 84 * p_picture + p_light / 2) as pair) pairs;
$$;
select pg_temp.assert(public.board_colors('rose', '{"dayOn":"#ABCDEF","weekFail":"red"}') = array['abcdef', '7dff00', 'ff0000'] and public.board_colors(null, null) = array['ffffff', '4dff00', 'ff2d00'], 'own colors are read wrong');

-- ---------------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------------

create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('10300000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
create function pg_temp.cheer(p_from integer, variadic p_to integer[])
returns integer language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(p_from));
  set local role authenticated;
  answer := public.cheer_people(array(select pg_temp.u(ids.id) from unnest(p_to) as ids(id)));
  reset role;
  return jsonb_array_length(answer -> 'cheered');
end;
$$;
create function pg_temp.seen(p_user integer)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(p_user));
  set local role authenticated;
  answer := public.get_cheers();
  reset role;
  return answer;
end;
$$;
create function pg_temp.board(p_user integer, p_uid text, p_days date[], p_caps integer default 1)
returns uuid language plpgsql as $$
declare
  device uuid;
  today date := (now() at time zone 'UTC')::date;
begin
  perform public.register_factory_device(p_uid, p_uid || '-token');
  perform public.claim_device_for_user(pg_temp.u(p_user), p_uid);
  update public.devices set timezone = 'UTC', day_reset_time = '00:00', weekly_target = 7, recipe_id = 'weekly_goal', recipe_engine = 1, last_seen_at = now(), flash_for_following = true
  where hardware_uid = p_uid returning id into device;
  insert into public.device_runtime_snapshots (device_id, revision, history_era, current_week_start, today_row, board_days, board_hash, week_targets, settings, day_log)
  select device, 1, 1, date_trunc('week', today)::date, extract(isodow from today)::integer - 1,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'test',
    (select jsonb_agg(7) from generate_series(1, 21)),
    jsonb_build_object('art_caps', p_caps, 'anchor_date', (today - 100)::text, 'recipe', jsonb_build_object('id', 'weekly_goal')),
    jsonb_build_object('end', today::text, 'n', 168, 'bits', (
      select string_agg(lpad(to_hex(value), 2, '0'), '' order by byte)
      from (select back / 8 as byte, sum(case when today - back = any (p_days) then 1 << (back % 8) else 0 end)::integer as value from generate_series(0, 167) back group by 1) bytes));
  insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
  select device, public.device_active_history_era(device), day, true, now(), 'device' from unnest(p_days) day
  on conflict (device_id, history_era, local_date) do update set is_done = true;
  return device;
end;
$$;
create function pg_temp.plays(p_device uuid) returns bigint language sql as $$
  select count(*) from public.device_commands where device_id = p_device and request_key like 'cheer:%';
$$;
-- An hour later.
create function pg_temp.hour() returns void language sql as $$
  update public.device_commands set requested_at = requested_at - interval '61 minutes' where request_key like 'cheer:%';
$$;

insert into auth.users (id, email) select pg_temp.u(number), 'test-cheer-' || number || '@example.invalid' from generate_series(1, 8) number;
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
-- One a day and one play an hour, as until 20270107100000: 119 has them without a limit.
update public.notification_settings set enabled = true, cheers = false, cheers_a_day = 1, cheer_pause = '1 hour';
select (now() at time zone 'UTC')::date as today \gset
select pg_temp.board(1, 'AO_T103_0001', array[:'today'::date]) as board_a \gset
select pg_temp.board(1, 'AO_T103_0002', array[date_trunc('week', :'today'::date)::date - 3]) as board_b \gset
update public.profiles set display_name = 'Friend ' || right(user_id::text, 1) where user_id::text like '10300000-%';
select pg_temp.sign_in(pg_temp.u(1));
select public.set_my_boards_shown(true) \g /dev/null
do $$ begin
  for number in 2..7 loop
    perform pg_temp.sign_in(pg_temp.u(number));
    perform pg_temp.assert(public.follow_person(pg_temp.u(1)) ->> 'status' = 'following', 'the test''s follows');
  end loop;
end $$;
select pg_temp.sign_in(null);
select pg_temp.assert(has_function_privilege('authenticated', 'public.cheer_people(uuid[], date[], uuid[], integer, integer)', 'execute') and not has_function_privilege('anon', 'public.cheer_people(uuid[], date[], uuid[], integer, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.play_cheers(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.play_waiting_cheers()', 'execute')
  and not has_function_privilege('authenticated', 'public.open_cheer(uuid, uuid, timestamptz, uuid)', 'execute')
  and not has_table_privilege('authenticated', 'public.cheers', 'select') and not has_table_privilege('authenticated', 'public.cheer_colors', 'select')
  and not has_table_privilege('authenticated', 'public.cheer_plays', 'select'), 'a right is wrong');
select pg_temp.assert(to_regprocedure('public.send_cheers(uuid[])') is null and to_regprocedure('public.light_cheer(uuid, uuid)') is null, 'the old cheer is still there');

-- Off, until it is switched on.
select pg_temp.assert(pg_temp.cheer(2, 1) = 0 and public.play_waiting_cheers() is null and not (pg_temp.seen(1) ->> 'available')::boolean, 'cheers went out while they are off');
update public.notification_settings set cheers = true;

-- Who, and once.
select pg_temp.assert(pg_temp.cheer(8, 1) = 0, 'somebody who doesn''t follow cheered');
select pg_temp.assert(pg_temp.cheer(1, 1, 2) = 0, 'a person cheered themselves, or a day that isn''t there');
select pg_temp.assert(pg_temp.cheer(2, 1) = 1 and pg_temp.cheer(2, 1) = 0, 'a cheer was refused, or counted twice');
select pg_temp.assert(pg_temp.plays(:'board_a') = 1 and pg_temp.plays(:'board_b') = 0, 'the board didn''t play, or the one without that day did');
select payload as sent from public.device_commands where request_key like 'cheer:%' \gset
select pg_temp.assert(:'sent'::jsonb @> '{"try": true, "show": "piece", "piece": "cheer"}' and public.board_art_data_is_valid(:'sent'::jsonb ->> 'data')
  and pg_temp.light(:'sent'::jsonb ->> 'data', 28, (extract(isodow from :'today'::date)::integer - 1) * 21) = 7, 'the cheer isn''t on today''s light');

-- Many friends: one play an hour, everybody in it.
select pg_temp.assert(pg_temp.cheer(3, 1) + pg_temp.cheer(4, 1) + pg_temp.cheer(5, 1) + pg_temp.cheer(6, 1) + pg_temp.cheer(7, 1) = 5, 'a friend was refused');
select pg_temp.sign_in(null);
select pg_temp.assert(public.play_waiting_cheers() = 0 and pg_temp.plays(:'board_a') = 1, 'the board played twice within the hour');
select pg_temp.assert((select count(distinct color) = 4 from public.cheer_colors where friend_id in (pg_temp.u(2), pg_temp.u(3), pg_temp.u(4), pg_temp.u(5)))
  and (select max(friends) = 2 from (select count(*) as friends from public.cheer_colors group by color) colors), 'the colors aren''t shared fairly');
update public.device_commands set status = 'applied' where request_key like 'cheer:%';
select pg_temp.hour();
-- Not at night.
update public.community_settings set flash_quiet_hours_enforced = true, flash_quiet_start = (now() at time zone 'UTC' - interval '1 hour')::time, flash_quiet_end = (now() at time zone 'UTC' + interval '1 hour')::time where id;
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a board played at night');
update public.community_settings set flash_quiet_start = (now() at time zone 'UTC' + interval '70 seconds')::time where id;
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a cheer went out in the last minute before the night');
update public.community_settings set flash_quiet_hours_enforced = false where id;
-- Nor against its switch, nor away, nor with old firmware.
update public.devices set flash_for_following = false where id = :'board_a';
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a board played against its switch');
update public.devices set flash_for_following = true, last_seen_at = now() - interval '1 hour' where id = :'board_a';
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a board that is away was sent a cheer');
update public.devices set last_seen_at = now() where id = :'board_a';
update public.device_runtime_snapshots set settings = settings - 'art_caps' where device_id = :'board_a';
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a board that can''t play it was sent a cheer');
update public.device_runtime_snapshots set settings = settings || '{"art_caps": 1}' where device_id = :'board_a';
-- One after the other, not all in the same moment.
update public.cheers set created_at = created_at - interval '1 minute' + right(from_user_id::text, 1)::integer * interval '1 second';
select pg_temp.assert(public.play_waiting_cheers() = 1, 'the five that waited didn''t play together');
select pg_temp.assert((select count(*) = 6 from public.cheer_plays), 'not everybody was in it');

select pg_temp.assert((select public.cheer_piece('comet', public.board_lights('weekly_goal', :'today'::date - 100, day_log, week_targets), public.board_colors(null, null),
    array_fill((extract(isodow from :'today'::date)::integer - 1) * 21, array[5]), array[1, 2, 3, 0, 1], p_seed => (select (payload ->> 'seed')::integer from public.device_commands where device_id = :'board_a' and request_key like 'cheer:%' and status = 'queued')) from public.device_runtime_snapshots where device_id = :'board_a')
  = (select payload ->> 'data' from public.device_commands where device_id = :'board_a' and request_key like 'cheer:%' and status = 'queued'), 'five friends at once didn''t get one show');

-- Failed, or never fetched: again after the hour, but not after a day.
select pg_temp.hour();
select pg_temp.assert(public.play_waiting_cheers() = 1, 'a cheer that was never fetched is lost');
select pg_temp.assert((select count(*) = 6 from public.cheer_plays), 'not everybody was in it');
update public.device_commands set status = 'failed' where request_key like 'cheer:%' and status = 'queued';
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a failed cheer was repeated within the hour');
update public.cheers set created_at = created_at - interval '25 hours';
select pg_temp.hour();
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a cheer was tried for more than a day');

-- Who sees it: the person cheered, by name and color. The sender only that they did.
select pg_temp.assert(jsonb_array_length(pg_temp.seen(1) -> 'received') = 6 and jsonb_array_length(pg_temp.seen(1) -> 'sent') = 0, 'the person cheered doesn''t see who');
select pg_temp.assert(jsonb_array_length(pg_temp.seen(2) -> 'received') = 0 and jsonb_array_length(pg_temp.seen(2) -> 'sent') = 1, 'a sender sees too much or too little');
select pg_temp.sign_in(pg_temp.u(2));
select public.see_cheers(array(select id from public.cheers));
select pg_temp.assert((select not bool_or(seen) from public.cheers), 'somebody else marked cheers as seen');
select pg_temp.sign_in(pg_temp.u(1));
select public.see_cheers(array(select id from public.cheers));
select pg_temp.assert((select bool_and(seen and told) from public.cheers), 'seen cheers still wait for a notification');

-- Only today's check-in, also in a completed week. Nothing older.
delete from public.cheers;
update public.devices set weekly_target = 1 where id = :'board_b';
select date_trunc('week', :'today'::date)::date - 7 as last_week \gset
create function pg_temp.open_at(p_at timestamp) returns text language sql as $$
  select coalesce(open.for_day::text, 'nothing') || case when open.week_start is null then '' else ' week' end from public.open_cheer(pg_temp.u(2), pg_temp.u(1), p_at at time zone 'UTC') open;
$$;
select pg_temp.assert(pg_temp.open_at(:'last_week'::date + 6 + time '23:59') = 'nothing', 'a completed week can be cheered on a day without a check-in');
select pg_temp.assert(pg_temp.open_at(:'last_week'::date + 4 + time '23:59') = (:'last_week'::date + 4)::text || ' week', 'the check-in that completes a week can''t be cheered');
select pg_temp.assert(pg_temp.open_at(:'last_week'::date + 7 + time '00:01') in ('nothing', :'today'), 'a week is cheered when it is over');
select pg_temp.assert(pg_temp.open_at(:'today'::date + time '23:59') = :'today', 'today can''t be cheered');
-- A notification cheers only what it told of.
create function pg_temp.cheer_of(p_day date) returns integer language plpgsql as $$
begin
  perform pg_temp.sign_in(pg_temp.u(2));
  return jsonb_array_length(public.cheer_people(array[pg_temp.u(1)], array[p_day]) -> 'cheered');
end;
$$;
select pg_temp.assert(pg_temp.cheer_of(:'today'::date - 1) = 0, 'a cheer for yesterday went to today');
select pg_temp.assert(pg_temp.cheer_of(:'today'::date) = 1, 'a cheer for the day of the notification was refused');
delete from public.cheers;
select pg_temp.assert(pg_temp.open_at(:'today'::date + 1 + time '00:01') = 'nothing', 'yesterday can still be cheered');
select pg_temp.assert(pg_temp.cheer(2, 1) = 1 and pg_temp.cheer(2, 1) = 0, 'a day was cheered twice, or not at all');
select pg_temp.assert((select count(*) = 1 from public.cheers where week_start is null and for_day = :'today'::date), 'the cheer isn''t for today');
-- A cheer for a week lands on the board of that week.
insert into public.cheers (from_user_id, to_user_id, for_day, week_start, color) values (pg_temp.u(2), pg_temp.u(1), :'last_week'::date + 4, :'last_week'::date, 0);
select pg_temp.assert(pg_temp.open_at(:'last_week'::date + 4 + time '12:00') = 'nothing', 'a week was cheered twice');
select pg_temp.sign_in(null);
select pg_temp.assert(public.play_cheers(:'board_b'), 'the board of that week didn''t play');
select pg_temp.assert((select commands.payload ->> 'data' = public.cheer_piece('comet', public.board_lights('weekly_goal', :'today'::date - 100, snapshots.day_log, snapshots.week_targets), public.board_colors(null, null),
    array[4 * 21 + 1], array[0], p_seed => (commands.payload ->> 'seed')::integer)
  from public.device_commands commands join public.device_runtime_snapshots snapshots on snapshots.device_id = commands.device_id
  where commands.device_id = :'board_b' and commands.request_key like 'cheer:%'), 'a week''s cheer doesn''t fly to the day its goal was reached');
-- A friend who cheered twice gets two lights, both on the week's; the others' first lights come before the second.
select pg_temp.hour();
update public.device_commands set status = 'applied' where request_key like 'cheer:%';
delete from public.cheers;
update public.device_runtime_snapshots set day_log = jsonb_set(day_log, '{bits}', to_jsonb(regexp_replace(day_log ->> 'bits', '.', 'f', 'g'))) where device_id = :'board_b';
insert into public.cheers (from_user_id, to_user_id, for_day, week_start, color, created_at) values
  (pg_temp.u(2), pg_temp.u(1), :'last_week'::date + 5, null, 0, now() - interval '2 minutes'),
  (pg_temp.u(2), pg_temp.u(1), :'last_week'::date + 4, :'last_week'::date, 0, now() - interval '1 minute'),
  (pg_temp.u(3), pg_temp.u(1), :'last_week'::date + 5, null, 1, now());
select pg_temp.assert(public.play_cheers(:'board_b'), 'three cheers of two friends didn''t play');
select pg_temp.assert((select count(*) = 3 from public.cheer_plays), 'a second cheer of the same friend stays waiting');
select pg_temp.assert((select public.cheer_piece('comet', public.board_lights('weekly_goal', :'today'::date - 100, day_log, week_targets), public.board_colors(null, null),
    array[4 * 21 + 1, 5 * 21 + 1, 4 * 21 + 1], array[0, 1, 0], p_seed => (select (payload ->> 'seed')::integer from public.device_commands where device_id = :'board_b' and request_key like 'cheer:%' and status = 'queued')) from public.device_runtime_snapshots where device_id = :'board_b')
  = (select payload ->> 'data' from public.device_commands where device_id = :'board_b' and request_key like 'cheer:%' and status = 'queued'), 'two cheers of one friend aren''t two lights on the week');

-- The board was reset an hour ago and counts from the start again: days from before it, maybe somebody else's, are not drawn.
select pg_temp.hour();
update public.device_commands set status = 'applied' where request_key like 'cheer:%';
delete from public.cheers;
insert into public.cheers (from_user_id, to_user_id, for_day, color) values (pg_temp.u(2), pg_temp.u(1), :'last_week'::date + 5, 0);
update public.boards set history_era_started_at = now() - interval '3 hours' where id = (select board_id from public.devices where id = :'board_b');
update public.devices set carries_board_since = now() - interval '3 hours', last_factory_reset_at = now() - interval '1 hour' where id = :'board_b';
update public.device_runtime_snapshots set revision = 14, created_at = now() - interval '2 hours', generated_at = now() - interval '2 hours' where device_id = :'board_b';
select pg_temp.assert(not public.play_cheers(:'board_b'), 'a cheer drew the days from before a reset');
insert into public.device_runtime_snapshots (device_id, revision, history_era, current_week_start, today_row, board_days, board_hash, week_targets, settings, day_log)
select device_id, 1, history_era, current_week_start, today_row, board_days, 'after', week_targets, settings,
  -- Only the cheered day.
  jsonb_set(day_log, '{bits}', to_jsonb((select string_agg(lpad(to_hex(case when back / 8 = byte then 1 << (back % 8) else 0 end), 2, '0'), '' order by byte)
    from generate_series(0, 20) byte, (select :'today'::date - (:'last_week'::date + 5) as back) day)))
from public.device_runtime_snapshots where device_id = :'board_b';
update public.devices set recovery_state = 'recovering' where id = :'board_b';
select pg_temp.assert(not public.play_cheers(:'board_b'), 'a cheer played on a board that is getting its days back');
update public.devices set recovery_state = 'ready', took_over_at_revision = 1 where id = :'board_b';
select pg_temp.assert(not public.play_cheers(:'board_b'), 'a cheer drew the days from before a restore');
update public.devices set took_over_at_revision = null where id = :'board_b';
select pg_temp.assert(public.play_cheers(:'board_b'), 'a cheer didn''t play after a reset');
select pg_temp.assert((select public.cheer_piece('comet', public.board_lights('weekly_goal', :'today'::date - 100, day_log, week_targets), public.board_colors(null, null),
    array[5 * 21 + 1], array[0], p_seed => (select (payload ->> 'seed')::integer from public.device_commands where device_id = :'board_b' and request_key like 'cheer:%' order by requested_at desc, ctid desc limit 1)) from public.device_runtime_snapshots where device_id = :'board_b' and revision = 1)
  = (select payload ->> 'data' from public.device_commands where device_id = :'board_b' and request_key like 'cheer:%' and status = 'queued'), 'a cheer drew other days than those since the reset');

-- One person, two boards, both done today: a cheer is for one of them.
select pg_temp.board(8, 'AO_T103_0003', array[:'today'::date]) as board_c \gset
select pg_temp.board(8, 'AO_T103_0004', array[:'today'::date]) as board_d \gset
select board_id as gym from public.devices where id = :'board_c' \gset
select board_id as reading from public.devices where id = :'board_d' \gset
select board_id as of_another from public.devices where id = :'board_a' \gset
select pg_temp.sign_in(pg_temp.u(8));
select public.set_my_boards_shown(true) \g /dev/null
do $$ begin
  for number in 5..7 loop
    perform pg_temp.sign_in(pg_temp.u(number));
    perform pg_temp.assert(public.follow_person(pg_temp.u(8)) ->> 'status' = 'following', 'the test''s follows');
  end loop;
end $$;
create function pg_temp.cheer_boards(p_from integer, variadic p_boards uuid[]) returns integer language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(p_from));
  set local role authenticated;
  answer := public.cheer_people(array(select pg_temp.u(8) from unnest(p_boards)), null, p_boards);
  reset role;
  return jsonb_array_length(answer -> 'cheered');
end;
$$;
create function pg_temp.cheered_boards(p_user integer) returns jsonb language sql as $$
  select jsonb_agg(sent -> 'board_id' order by sent ->> 'board_id') from jsonb_array_elements(pg_temp.seen(p_user) -> 'sent') sent where sent ->> 'user_id' = pg_temp.u(8)::text;
$$;
delete from public.cheers;
select pg_temp.assert(pg_temp.cheer_boards(5, :'of_another') = 0, 'a cheer went to a board of somebody else');
select pg_temp.assert(pg_temp.cheer_boards(5, :'gym') = 1 and pg_temp.cheer_boards(5, :'gym') = 0, 'a board was cheered twice, or not at all');
select pg_temp.assert(pg_temp.plays(:'board_c') = 1 and pg_temp.plays(:'board_d') = 0, 'a cheer for one board didn''t play there, or played on the other');
select pg_temp.assert(pg_temp.cheered_boards(5) = jsonb_build_array(:'gym'), 'the app isn''t told which board I cheered');
select pg_temp.assert((select count(*) = 1 and bool_and(got ->> 'board_id' = :'gym') from jsonb_array_elements(pg_temp.seen(8) -> 'received') got), 'the person isn''t told which board it is for');
select pg_temp.sign_in(null);
select pg_temp.assert(public.play_waiting_cheers() = 0 and pg_temp.plays(:'board_d') = 0, 'the other board played it later');
-- For the person it is done; the other board is still open.
select pg_temp.assert(pg_temp.cheer(5, 8) = 0, 'a second cheer went out for the person');
select pg_temp.assert(pg_temp.cheer_boards(5, :'reading') = 1 and pg_temp.plays(:'board_d') = 1, 'the other board couldn''t be cheered');
-- Without a board, as from app 2.5.0: both play, and both are done. In one call each board counts.
select pg_temp.hour();
update public.device_commands set status = 'applied' where request_key like 'cheer:%';
select pg_temp.assert(pg_temp.cheer(6, 8) = 1 and pg_temp.plays(:'board_c') = 2 and pg_temp.plays(:'board_d') = 2, 'a cheer for the person didn''t play on both boards');
select pg_temp.assert(pg_temp.cheer_boards(6, :'gym', :'reading') = 0, 'a board was cheered again after a cheer for the person');
select pg_temp.assert(pg_temp.cheer_boards(7, :'gym', :'reading', null) = 2, 'two boards in one call');
-- A completed week on one board is not one on the other.
update public.devices set weekly_target = 1 where id = :'board_c';
delete from public.cheers;
select pg_temp.assert(pg_temp.cheer_boards(5, :'gym', :'reading') = 2, 'two boards with different weeks');
select pg_temp.assert((select count(*) filter (where week_start is not null and board_id = :'gym') = 1 and count(*) filter (where week_start is not null and board_id = :'reading') = 0 from public.cheers), 'the week of one board was cheered on the other');

-- Hidden, switched off for this friend, blocked, gone.
delete from public.cheers;
select pg_temp.hour();
select pg_temp.sign_in(pg_temp.u(1));
select public.block_user(pg_temp.u(3)) \g /dev/null
select pg_temp.assert(pg_temp.cheer(3, 1) = 0, 'a blocked person cheered');
update public.device_memberships set role = 'viewer', status = 'revoked' where user_id = pg_temp.u(4);
select pg_temp.assert(pg_temp.cheer(4, 1) = 0, 'somebody who doesn''t follow any more cheered');
insert into public.account_deletion_requests (user_id, status) values (pg_temp.u(2), 'pending');
select pg_temp.assert((select count(*) = 0 from public.cheer_colors where friend_id = pg_temp.u(2)), 'a deleted account keeps its color');

-- Closing People closes cheers.
update public.community_settings set community_enabled = false where id;
select pg_temp.assert(not has_function_privilege('authenticated', 'public.cheer_people(uuid[], date[], uuid[], integer, integer)', 'execute') and not has_function_privilege('authenticated', 'public.get_cheers()', 'execute'), 'cheers stay open without People');

rollback;
