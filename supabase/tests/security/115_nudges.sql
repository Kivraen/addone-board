-- Nudges (20270101100000, 20270101110000).
--
-- Fails if: a board can be nudged on a day that doesn't decide its week, in the
-- morning, at night or once today is done; somebody nudges a person who doesn't
-- follow them back, who blocked them or who takes no nudges, or twice a day;
-- links or refused words go out; a board gets no command for a new nudge, or a
-- second one for the same, so that it blinks again after the press; it isn't
-- told to stop when nothing waits any more; a board that can't blink gets any;
-- the owner's choice of art and a waiting nudge swallow each other;
-- a trial reaches anybody outside it; a phone is told twice or at all with the kind switched
-- off; or anybody but the person nudged reads the message.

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
-- People. The boards' clocks stand between 18:00 and 19:00, whenever this runs.
-- ---------------------------------------------------------------------------

create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('11500000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
-- Where it is this hour now, on the same day for 18 and 19.
create function pg_temp.zone(p_hour integer) returns text language sql stable as $$
  select 'Etc/GMT' || case when hours.ahead > 0 then '-' || hours.ahead else '+' || -hours.ahead end
  from (select p_hour - utc.hour - case when 19 - utc.hour > 14 then 24 else 0 end as ahead
        from (select extract(hour from now() at time zone 'UTC')::integer as hour) utc) hours;
$$;
create function pg_temp.board(p_user integer, p_uid text, p_zone text)
returns uuid language plpgsql as $$
declare
  device uuid;
  today date := (now() at time zone p_zone)::date;
begin
  perform public.register_factory_device(p_uid, p_uid || '-token');
  perform public.claim_device_for_user(pg_temp.u(p_user), p_uid);
  update public.devices set timezone = p_zone, day_reset_time = '00:00', weekly_target = 7, recipe_id = 'weekly_goal', recipe_engine = 1, last_seen_at = now(), flash_for_following = true, flash_quiet_hours = true
  where hardware_uid = p_uid returning id into device;
  insert into public.device_runtime_snapshots (device_id, revision, history_era, current_week_start, today_row, board_days, board_hash, week_targets, settings, day_log)
  select device, 1, 1, date_trunc('week', today)::date, extract(isodow from today)::integer - 1,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'test',
    (select jsonb_agg(7) from generate_series(1, 21)),
    jsonb_build_object('art_caps', 2, 'anchor_date', (today - 100)::text, 'recipe', jsonb_build_object('id', 'weekly_goal')),
    jsonb_build_object('end', today::text, 'n', 168, 'bits', repeat('0', 42));
  return device;
end;
$$;
create function pg_temp.days(p_device uuid, p_days date[])
returns void language sql as $$
  delete from public.device_day_states where device_id = p_device;
  insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
  select p_device, public.device_active_history_era(p_device), day, true, now(), 'device' from unnest(p_days) day;
$$;
create function pg_temp.nudge(p_from integer, p_device uuid, p_message text default 'You can do it', p_later integer default 0)
returns text language plpgsql as $$
declare
  answer jsonb;
  board uuid := (select board_id from public.devices where id = p_device);
  day date := (select (now() at time zone timezone)::date + p_later from public.devices where id = p_device);
begin
  perform pg_temp.sign_in(pg_temp.u(p_from));
  set local role authenticated;
  answer := public.send_nudge(board, p_message, day);
  reset role;
  perform pg_temp.sign_in(null);
  return answer ->> 'status';
end;
$$;
create function pg_temp.seen(p_user integer)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(p_user));
  set local role authenticated;
  answer := public.get_nudges();
  reset role;
  perform pg_temp.sign_in(null);
  return answer;
end;
$$;
-- The page with all of the last 30 days (20270116100000).
create function pg_temp.history(p_user integer)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(p_user));
  set local role authenticated;
  answer := public.get_nudge_history();
  reset role;
  perform pg_temp.sign_in(null);
  return answer;
end;
$$;
create function pg_temp.received(p_user integer) returns integer language sql as $$ select jsonb_array_length(pg_temp.seen(p_user) -> 'received'); $$;
-- The colors in which a friend's app shows that board, and those the board was told.
create function pg_temp.lights(p_user integer, p_device uuid) returns jsonb language sql as $$
  select blink -> 'colors' from jsonb_array_elements(pg_temp.seen(p_user) -> 'blinks') blink
  where blink ->> 'board_id' = (select board_id::text from public.devices where id = p_device);
$$;
create function pg_temp.on_board(p_device uuid) returns jsonb language sql as $$
  select jsonb_agg(array_position(array['ff3296', 'ff9632', 'c8ff32', '32ffc8'], color) - 1 order by place)
  from (select payload from public.device_commands where device_id = p_device and request_key like 'nudge:%' order by requested_at desc, ctid desc limit 1) sent
  cross join lateral jsonb_array_elements_text(sent.payload -> 'nudge' -> 'colors') with ordinality as colors(color, place);
$$;
create function pg_temp.pressed(p_device uuid, p_nudge text) returns void language sql as $$
  update public.device_runtime_snapshots set settings = settings - 'nudge_stopped' - 'nudge_id' || case when p_nudge is null then '{}'::jsonb else jsonb_build_object('nudge_stopped', true, 'nudge_id', p_nudge) end
  where device_id = p_device;
$$;
create function pg_temp.plays(p_device uuid) returns bigint language sql as $$
  select count(*) from public.device_commands where device_id = p_device and request_key like 'nudge:%';
$$;
-- Played, and that long ago.
create function pg_temp.later(p_time interval) returns void language sql as $$
  update public.device_commands set status = 'applied', requested_at = requested_at - p_time where request_key like 'nudge:%';
  update public.nudges set created_at = created_at - p_time;
$$;
-- What the board was sent last, and what it reports.
create function pg_temp.last(p_device uuid) returns jsonb language sql as $$
  select payload -> 'nudge' from public.device_commands where device_id = p_device and request_key like 'nudge:%' order by requested_at desc, ctid desc limit 1;
$$;
create function pg_temp.blinks(p_device uuid, p_blinks boolean) returns void language sql as $$
  update public.device_runtime_snapshots
  set settings = settings - 'nudge' || case when p_blinks then '{"nudge": {"until": "2026-12-29T08:00:00Z"}}'::jsonb else '{}'::jsonb end
  where device_id = p_device;
$$;
-- What a phone gets at that moment.
create function pg_temp.told(p_user integer, p_after interval default '0')
returns jsonb language plpgsql as $$
declare
  answer jsonb := public.claim_notifications(now() + p_after);
begin
  return (
    select coalesce(jsonb_agg(entries - 'id' - 'phones' - 'device_id' order by entries ->> 'kind'), '[]'::jsonb)
    from jsonb_array_elements(answer) entries
    join public.notifications sent on sent.id = (entries ->> 'id')::uuid and sent.user_id = pg_temp.u(p_user)
    where entries ->> 'kind' in ('nudge', 'nudged')
  );
end;
$$;

insert into auth.users (id, email) select pg_temp.u(number), 'test-nudge-' || number || '@example.invalid' from generate_series(1, 6) number;
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
update public.notification_settings set enabled = true, nudges = false;
select pg_temp.zone(18) as zone, pg_temp.zone(19) as evening \gset
select (now() at time zone :'zone')::date as today, date_trunc('week', now())::date as monday \gset
select pg_temp.board(1, 'AO_T115_0001', :'zone') as board \gset
do $$ begin
  for number in 2..6 loop perform pg_temp.board(number, 'AO_T115_000' || number, pg_temp.zone(18)); end loop;
end $$;
-- Only whoever did theirs can nudge.
select pg_temp.days(id, array[:'today'::date]) from public.devices where hardware_uid like 'AO_T115_%' and id <> :'board';
update public.profiles set display_name = 'Friend ' || right(user_id::text, 1) where user_id::text like '11500000-%';
do $$ begin
  for number in 1..6 loop
    perform pg_temp.sign_in(pg_temp.u(number));
    perform public.set_my_boards_shown(true);
  end loop;
  -- Friend 6 follows and isn't followed back.
  for number in 2..6 loop
    perform pg_temp.sign_in(pg_temp.u(number));
    perform pg_temp.assert(public.follow_person(pg_temp.u(1)) ->> 'status' = 'following', 'the test''s follows');
    if number < 6 then
      perform pg_temp.sign_in(pg_temp.u(1));
      perform pg_temp.assert(public.follow_person(pg_temp.u(number)) ->> 'status' = 'following', 'the test''s follows back');
    end if;
  end loop;
end $$;
select pg_temp.sign_in(null);

select pg_temp.assert(
  not exists (
    select 1 from unnest(array['nudge_day(uuid,timestamptz)', 'week_needs_day(uuid,date)', 'nudge_boards(uuid,timestamptz)', 'nudge_blinks(uuid,timestamptz)', 'waiting_nudges(uuid,timestamptz)', 'play_nudges(uuid)',
      'play_waiting_nudges()', 'settle_nudges(uuid)', 'may_nudge(uuid,uuid)', 'nudges_on(uuid)', 'nudges_on_trial(uuid,uuid)', 'nudge_trial_day(uuid,timestamptz)', 'board_open_day(uuid,timestamptz)', 'claim_nudges(uuid,jsonb,boolean,boolean,date,timestamptz)']) name
    where has_function_privilege('authenticated', ('public.' || name)::regprocedure, 'execute') or has_function_privilege('anon', ('public.' || name)::regprocedure, 'execute')
  )
  and not exists (
    select 1 from unnest(array['get_nudges()', 'get_nudge_history()', 'send_nudge(uuid,text,date)', 'report_nudge(uuid,text)', 'allow_nudges(boolean)', 'hide_nudge_words(boolean)']) name
    where not has_function_privilege('authenticated', ('public.' || name)::regprocedure, 'execute') or has_function_privilege('anon', ('public.' || name)::regprocedure, 'execute')
  )
  and not has_table_privilege('authenticated', 'public.nudges', 'select') and not has_table_privilege('authenticated', 'public.nudge_refusals', 'select') and not has_table_privilege('authenticated', 'public.nudge_readers', 'select')
  and has_function_privilege('service_role', 'public.play_waiting_nudges()', 'execute'), 'a right is wrong');

-- ---------------------------------------------------------------------------
-- The day
-- ---------------------------------------------------------------------------

create function pg_temp.open_at(p_device uuid, p_goal integer, p_done integer[], p_day integer, p_clock time default '15:00', p_seen interval default '1 minute')
returns boolean language plpgsql as $$
declare
  monday date := date_trunc('week', now())::date;
  moment timestamptz := (monday + p_day + p_clock) at time zone 'UTC';
begin
  update public.devices set timezone = 'UTC', weekly_target = p_goal, last_seen_at = moment - p_seen where id = p_device;
  perform pg_temp.days(p_device, array(select monday + day from unnest(p_done) day));
  return public.nudge_day(p_device, moment) is not distinct from monday + p_day;
end;
$$;
select pg_temp.assert(pg_temp.open_at(:'board', 4, '{0,1}', 5), 'Saturday, two missing: closed');
select pg_temp.assert(pg_temp.open_at(:'board', 3, '{0,1}', 6), 'Sunday, one missing: closed');
select pg_temp.assert(pg_temp.open_at(:'board', 7, '{0,1}', 2), 'Wednesday, every day needed: closed');
select pg_temp.assert(pg_temp.open_at(:'board', 4, '{0,1}', 3), 'closed with a day to spare');
select pg_temp.assert(pg_temp.open_at(:'board', 4, '{0,1}', 6), 'closed because the goal is out of reach');
select pg_temp.assert(pg_temp.open_at(:'board', 7, '{-1}', 0) and pg_temp.open_at(:'board', 3, '{-1}', 0), 'closed on a Monday');
select pg_temp.assert(not pg_temp.open_at(:'board', 3, '{0,1,6}', 6), 'today is done');
select pg_temp.assert(not pg_temp.open_at(:'board', 3, '{0,1,2}', 6), 'the week is done');
select pg_temp.assert(pg_temp.open_at(:'board', 3, '{0,1}', 6, '00:01') and pg_temp.open_at(:'board', 3, '{0,1}', 6, '23:59'), 'not at every hour');
select pg_temp.assert(pg_temp.open_at(:'board', 3, '{0,1}', 6, '15:00', '2 days'), 'closed because the board is away');
select pg_temp.assert(not pg_temp.open_at(:'board', 1, '{-9}', 6), 'a board that isn''t used');
update public.devices set recipe_id = 'simple' where id = :'board';
select pg_temp.assert(pg_temp.open_at(:'board', 3, '{0,1,2}', 6) and not pg_temp.open_at(:'board', 3, '{0,1,6}', 6), 'a board without a goal: its open day, and only that');
update public.devices set recipe_id = 'weekly_goal' where id = :'board';

-- ---------------------------------------------------------------------------
-- A trial between two people, while nudges are off for everyone
-- ---------------------------------------------------------------------------

update public.devices set timezone = :'zone', weekly_target = 7, last_seen_at = now() where id = :'board';
select pg_temp.days(:'board', array[:'today'::date - 1]);
select pg_temp.assert(public.play_waiting_nudges() is null, 'something ran while nudges are off');
update public.notification_settings set nudge_trial = array[pg_temp.u(2)];
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'closed' and not (pg_temp.seen(1) ->> 'available')::boolean, 'one person in the trial reached another outside it');
update public.notification_settings set nudge_trial = array[pg_temp.u(1), pg_temp.u(2)];
-- An app from before nudges never asks for them.
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'closed', 'somebody whose app can''t show or report a nudge got one');
select pg_temp.assert((pg_temp.seen(1) ->> 'available')::boolean and not (pg_temp.seen(3) ->> 'available')::boolean
  and pg_temp.nudge(3, :'board') = 'closed' and pg_temp.seen(3) -> 'open' = '[]'::jsonb, 'somebody outside the trial can nudge');
select pg_temp.assert(jsonb_array_length(pg_temp.seen(2) -> 'open') = 1 and pg_temp.nudge(2, :'board') = 'sent' and pg_temp.received(1) = 1 and pg_temp.plays(:'board') = 1, 'the trial doesn''t work');
select pg_temp.later('5 minutes');
select pg_temp.assert(public.play_waiting_nudges() = 0, 'the trial''s nudge was sent twice');
select last_seen_at as seen from public.devices where id = :'board' \gset
update public.devices set last_seen_at = now() + interval '1 day' where id = :'board';
select pg_temp.assert(public.nudge_trial_day(:'board', (:'today'::date + time '00:01') at time zone :'zone') = :'today'::date
  and public.nudge_trial_day(:'board', (:'today'::date + time '23:59') at time zone :'zone') = :'today'::date, 'the trial stops at night');
update public.devices set last_seen_at = :'seen' where id = :'board';
select pg_temp.later('30 minutes');
select pg_temp.days(:'board', array[:'today'::date]);
select pg_temp.assert(pg_temp.received(1) = 0 and public.play_waiting_nudges() = 0 and pg_temp.nudge(2, :'board') = 'closed', 'the trial goes on after the press');
select pg_temp.days(:'board', array[]::date[]);
update public.notification_settings set nudge_trial = '{}';
select pg_temp.assert(pg_temp.received(1) = 0 and public.play_waiting_nudges() is null, 'the trial goes on after its end');
select pg_temp.blinks(:'board', true);
select pg_temp.assert(public.play_waiting_nudges() = 1 and pg_temp.last(:'board') = 'false', 'a board goes on blinking after the end of the trial');
select pg_temp.blinks(:'board', false);
delete from public.nudges;
delete from public.device_commands where request_key like 'nudge:%';

-- From here on every open day counts, so that this runs on any day of the week.
create or replace function public.nudge_day(p_device_id uuid, p_at timestamptz)
returns date language sql stable security definer set search_path = public as $$ select public.board_open_day(p_device_id, p_at); $$;
create function pg_temp.needs_today() returns void language sql as $$
  create or replace function public.week_needs_day(p_device_id uuid, p_day date) returns boolean language sql stable security definer set search_path = public as 'select true';
$$;
create function pg_temp.spares_today() returns void language sql as $$
  create or replace function public.week_needs_day(p_device_id uuid, p_day date) returns boolean language sql stable security definer set search_path = public as 'select false';
$$;
select pg_temp.needs_today();
update public.devices set timezone = :'zone', weekly_target = 7, last_seen_at = now() where id = :'board';
select pg_temp.days(:'board', array[]::date[]);

-- ---------------------------------------------------------------------------
-- Who, and what
-- ---------------------------------------------------------------------------

select pg_temp.assert(pg_temp.nudge(2, :'board') = 'closed' and public.play_waiting_nudges() is null and not (pg_temp.seen(2) ->> 'available')::boolean
  and pg_temp.seen(2) -> 'open' = '[]'::jsonb, 'nudges went out while they are off');
update public.notification_settings set nudges = true;
select pg_temp.assert(jsonb_array_length(pg_temp.seen(2) -> 'open') = 1 and jsonb_array_length(pg_temp.seen(6) -> 'open') = 0, 'the wrong people can nudge');
select pg_temp.assert(pg_temp.nudge(6, :'board') = 'closed', 'somebody who isn''t followed back nudged');
select pg_temp.assert(pg_temp.nudge(1, :'board') = 'closed', 'a person nudged themselves');
-- What they write is theirs, unless the filter is switched on (20270114100000).
savepoint words;
select pg_temp.assert(pg_temp.nudge(2, :'board', 'fuck you, see https://example.com/x') = 'sent', 'a private message is filtered');
select pg_temp.assert(exists (select 1 from public.nudges where message = 'fuck you, see https://example.com/x'), 'the message isn''t as it was written');
rollback to savepoint words;
update public.notification_settings set nudge_filter = true;
select pg_temp.assert(pg_temp.nudge(2, :'board', 'look at example.com/x') = 'words' and pg_temp.nudge(2, :'board', 'https://a.b') = 'words', 'a link went out');
select pg_temp.assert(pg_temp.nudge(2, :'board', U&'f\200Buck you') = 'words' and pg_temp.nudge(2, :'board', U&'f\200Duck you') = 'words', 'a refused word went out with something invisible in it');
select pg_temp.assert(pg_temp.nudge(2, :'board', 'Hey', -1) = 'closed', 'a message written yesterday went out');
do $$
declare
  message text;
begin
  foreach message in array array[repeat('x', 81), U&'\200B', U&' \3164 ', U&'\200D\200D', U&'\FE0F'] loop
    begin
      perform pg_temp.nudge(2, (select id from public.devices where hardware_uid = 'AO_T115_0001'), message);
      raise exception 'TEST FAILED: a message that is too long or empty went out';
    exception when raise_exception then
      if sqlerrm like 'TEST FAILED%' then raise; end if;
    end;
  end loop;
end $$;
-- After several reports.
update public.profiles set community_status = 'hidden' where user_id = pg_temp.u(2);
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'closed', 'a hidden person nudged');
update public.profiles set community_status = 'active' where user_id = pg_temp.u(2);
select pg_temp.sign_in(pg_temp.u(1));
select public.allow_nudges(false);
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'closed' and not (pg_temp.seen(1) ->> 'allowed')::boolean, 'somebody who takes no nudges got one');
select pg_temp.sign_in(pg_temp.u(1));
select public.allow_nudges(true);
select pg_temp.assert(pg_temp.nudge(2, :'board', E'  Come on,\n you!  ') = 'sent' and pg_temp.nudge(2, :'board', 'Again') = 'sent', 'a nudge was refused, or a second try got no answer');
select pg_temp.assert((select count(*) = 1 from public.nudges where from_user_id = pg_temp.u(2)), 'a nudge went out twice');
select pg_temp.assert(pg_temp.seen(1) -> 'received' -> 0 ->> 'message' = 'Come on, you!' and pg_temp.received(1) = 1 and pg_temp.received(2) = 0 and pg_temp.received(3) = 0
  and jsonb_array_length(pg_temp.seen(2) -> 'sent') = 1, 'the message isn''t with the person nudged, or not only there');

-- ---------------------------------------------------------------------------
-- On the board
-- ---------------------------------------------------------------------------

select pg_temp.assert(pg_temp.plays(:'board') = 1, 'the board heard nothing');
select pg_temp.last(:'board') as sent \gset
-- In the app the board blinks for the sender, and for others who follow each other with its owner, but not for the owner or a follower who isn't followed back.
select pg_temp.assert(pg_temp.lights(2, :'board') = pg_temp.on_board(:'board') and pg_temp.lights(5, :'board') = pg_temp.on_board(:'board'), 'a friend sees another picture than the board: ' || (pg_temp.seen(2) ->> 'blinks'));
select pg_temp.assert(pg_temp.seen(1) -> 'blinks' = '[]'::jsonb, 'an owner is told of their own board twice');
select pg_temp.assert(pg_temp.seen(6) -> 'blinks' = '[]'::jsonb, 'somebody who isn''t followed back sees the light');
select pg_temp.assert(:'sent'::jsonb - 'id' - 'until' - 'colors' = '{"beat_ms": 2800}' and :'sent'::jsonb ->> 'id' = (select id::text from public.nudges)
  and jsonb_array_length(:'sent'::jsonb -> 'colors') = 1 and :'sent'::jsonb -> 'colors' ->> 0 ~ '^[0-9a-f]{6}$', 'one friend: ' || :'sent');
-- Through the night, until the board's next day has begun.
select pg_temp.assert(:'sent'::jsonb ->> 'until' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$'
  and (:'sent'::jsonb ->> 'until')::timestamptz = (:'today'::date + 1 + time '01:00') at time zone :'zone', 'it ends at another time: ' || :'sent');
-- One that is on its way, or that the board refused, isn't sent again at once.
select pg_temp.assert(public.play_waiting_nudges() = 0, 'it was sent twice in a row');
update public.device_commands set status = 'failed', requested_at = requested_at - interval '3 minutes' where request_key like 'nudge:%';
select pg_temp.assert(public.play_waiting_nudges() = 1, 'a refused one was never sent again');
-- One that arrived never is: after a press it stays off, whatever the board reports.
select pg_temp.later('5 minutes');
select pg_temp.blinks(:'board', true);
select pg_temp.assert(public.play_waiting_nudges() = 0, 'a nudge that waits was ended or sent again');
select pg_temp.blinks(:'board', false);
select pg_temp.assert(public.play_waiting_nudges() = 0, 'it came back after the press');
-- Each friend more: at once, with everyone's color, and faster.
select pg_temp.assert(pg_temp.nudge(3, :'board') = 'sent' and pg_temp.last(:'board') ->> 'beat_ms' = '1500' and jsonb_array_length(pg_temp.last(:'board') -> 'colors') = 2, 'the second friend changed nothing');
select pg_temp.later('5 minutes');
select pg_temp.assert(pg_temp.nudge(4, :'board') = 'sent' and pg_temp.last(:'board') ->> 'beat_ms' = '900' and jsonb_array_length(pg_temp.last(:'board') -> 'colors') = 3, 'the third friend changed nothing');
select pg_temp.assert((select count(distinct color) = 3 from public.nudges where board_id = (select board_id from public.devices where id = :'board')), 'three friends share a color');
select pg_temp.assert(jsonb_array_length(pg_temp.lights(5, :'board')) = 3 and pg_temp.lights(5, :'board') = pg_temp.on_board(:'board') and pg_temp.lights(2, :'board') = pg_temp.on_board(:'board'), 'with three friends the app shows another picture than the board');
select pg_temp.assert(pg_temp.seen(6) -> 'blinks' = '[]'::jsonb, 'with three friends somebody who isn''t followed back sees the light');
-- A press stops the picture, too, but not one for a nudge before the last.
select pg_temp.pressed(:'board', (select id::text from public.nudges order by created_at limit 1));
select pg_temp.assert(jsonb_array_length(pg_temp.lights(5, :'board')) = 3, 'an earlier press hides the nudges after it');
select pg_temp.pressed(:'board', (select id::text from public.nudges order by created_at desc limit 1));
select pg_temp.assert(pg_temp.lights(5, :'board') is null and pg_temp.lights(2, :'board') is null, 'the picture blinks after the press');
select pg_temp.pressed(:'board', null);
-- Somebody whose flashes are off for the owner: the others don't see that light, and that person isn't told.
update public.device_memberships set celebration_enabled = false
where user_id = pg_temp.u(1) and role = 'viewer' and device_id = (select id from public.devices where hardware_uid = 'AO_T115_0003');
select pg_temp.assert(jsonb_array_length(pg_temp.lights(5, :'board')) = 2 and jsonb_array_length(pg_temp.lights(3, :'board')) = 3, 'a light that is turned off shows, or its sender can tell');
update public.device_memberships set celebration_enabled = true
where user_id = pg_temp.u(1) and role = 'viewer' and device_id = (select id from public.devices where hardware_uid = 'AO_T115_0003');
select pg_temp.later('30 minutes');
select pg_temp.blinks(:'board', true);
-- It ends when the week no longer needs today, with another habit, and against the board's switch.
select pg_temp.spares_today();
select pg_temp.assert(public.play_waiting_nudges() = 1 and pg_temp.last(:'board') = 'false' and pg_temp.received(1) = 0, 'it goes on although the week doesn''t need today');
select pg_temp.assert(public.play_waiting_nudges() = 0, 'it was ended twice in a row');
delete from public.device_commands where payload = '{"nudge": false}';
select pg_temp.needs_today();
update public.nudges set history_era = history_era + 1;
select pg_temp.assert(public.play_waiting_nudges() = 1 and pg_temp.last(:'board') = 'false' and pg_temp.received(1) = 0, 'it goes on with another habit');
delete from public.device_commands where payload = '{"nudge": false}';
update public.nudges set history_era = history_era - 1;
update public.devices set flash_for_following = false where id = :'board';
select pg_temp.assert(public.play_waiting_nudges() = 1 and pg_temp.last(:'board') = 'false', 'it goes on although flashes are off');
select pg_temp.assert(pg_temp.lights(5, :'board') is null and jsonb_array_length(pg_temp.lights(2, :'board')) = 1, 'the picture blinks for others although the board is dark, or its owner''s switch shows');
delete from public.device_commands where payload = '{"nudge": false}';
update public.devices set flash_for_following = true where id = :'board';
-- At once when the person turns nudges off.
select pg_temp.sign_in(pg_temp.u(1));
select public.allow_nudges(false);
select pg_temp.assert(pg_temp.last(:'board') = 'false', 'it goes on although the person takes no nudges');
select public.allow_nudges(true);
select pg_temp.sign_in(null);
delete from public.device_commands where request_key like 'nudge:%';
select pg_temp.blinks(:'board', false);
-- From here on nothing has reached the board yet. Not on top of many commands that wait.
insert into public.device_commands (device_id, kind, payload, request_key)
select :'board', 'set_day_state', '{}', 'waits:' || number from generate_series(1, 10) number;
select pg_temp.assert(public.play_waiting_nudges() = 0, 'it joined a queue that is long');
delete from public.device_commands where request_key like 'waits:%';
-- Not without the board, not to one that is in another day, and not to one that can't.
update public.devices set last_seen_at = now() - interval '3 minutes' where id = :'board';
select pg_temp.assert(public.play_waiting_nudges() = 0, 'it was sent while the board was away');
update public.devices set last_seen_at = now() where id = :'board';
update public.device_runtime_snapshots set day_log = jsonb_set(day_log, '{end}', to_jsonb((:'today'::date - 1)::text)) where device_id = :'board';
select pg_temp.assert(public.play_waiting_nudges() = 0, 'it was sent to a board that is still in yesterday');
update public.device_runtime_snapshots set day_log = jsonb_set(day_log, '{end}', to_jsonb(:'today'::text)), settings = jsonb_set(settings, '{art_caps}', '1') where device_id = :'board';
select pg_temp.assert(public.play_waiting_nudges() = 0, 'a board that can''t blink got the command');
update public.device_runtime_snapshots set settings = jsonb_set(settings, '{art_caps}', '2') where device_id = :'board';
select pg_temp.assert(public.play_waiting_nudges() = 1, 'the board never heard of it');
-- Never answered: turned off, it is taken back, and an end follows in case it did arrive.
select pg_temp.sign_in(pg_temp.u(1));
select public.allow_nudges(false);
select pg_temp.assert((select jsonb_agg(payload) = '[{"nudge": false}]' from public.device_commands where device_id = :'board' and request_key like 'nudge:%' and status = 'queued'), 'an old nudge can still light the board');
select public.allow_nudges(true);
select pg_temp.sign_in(null);
-- And a newer one takes its place.
select pg_temp.assert(public.play_waiting_nudges() = 1, 'turned on again, nothing was sent');
select pg_temp.assert((select count(*) = 1 and bool_and(payload -> 'nudge' ? 'id') from public.device_commands where device_id = :'board' and request_key like 'nudge:%' and status = 'queued'), 'two nudge commands wait at once');
-- The owner chooses art while it waits: two commands, neither with the other's part.
select pg_temp.sign_in(pg_temp.u(1));
select public.send_board_art_from_app(:'board', '{"show": "clock"}') \g /dev/null
select public.send_board_art_from_app(:'board', '{"minutes": 5}') \g /dev/null
select pg_temp.sign_in(null);
select pg_temp.assert((select count(*) = 1 from public.device_commands where device_id = :'board' and status = 'queued' and payload ? 'nudge')
  and (select jsonb_agg(payload) = '[{"show": "clock", "minutes": 5}]' from public.device_commands where device_id = :'board' and status = 'queued' and kind = 'apply_board_art' and not payload ? 'nudge'),
  'a choice of art swallowed the nudge, or took it along');
update public.device_commands set status = 'applied' where device_id = :'board' and request_key not like 'nudge:%' and status = 'queued';

-- ---------------------------------------------------------------------------
-- On the phone
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(pg_temp.u(1));
select public.register_notification_phone(repeat('a', 64), 'studio.addone', false, 'UTC');
select pg_temp.sign_in(pg_temp.u(2));
select public.register_notification_phone(repeat('b', 64), 'studio.addone', false, 'UTC');
select pg_temp.sign_in(null);
update public.notification_phones set timezone = :'evening' where user_id in (pg_temp.u(1), pg_temp.u(2));
-- The board is there all the time.
update public.devices set last_seen_at = now() + interval '1 day' where id = :'board';
select pg_temp.told(1) as told \gset
select pg_temp.assert(jsonb_array_length(:'told') = 1 and :'told'::jsonb @> '[{"kind": "nudge", "people": [{"name": "Friend 2", "message": "Come on, you!"}, {"name": "Friend 3"}, {"name": "Friend 4"}]}]', 'the phone was told something else: ' || :'told');
select pg_temp.assert(pg_temp.told(1, '15 minutes') = '[]', 'the phone was told twice');
select pg_temp.assert(not exists (select 1 from public.notifications sent where to_jsonb(sent)::text like '%Come on%'), 'a message was kept with the notifications');
-- A second one within ten minutes waits.
select pg_temp.assert(pg_temp.nudge(5, :'board') = 'sent' and pg_temp.told(1, '5 minutes') = '[]' and jsonb_array_length(pg_temp.told(1, '11 minutes')) = 1, 'a second nudge came at once, or never');

-- Offensive words: said to be some, and not on the phone, until I want to see them.
select pg_temp.assert((pg_temp.seen(1) ->> 'hides_words')::boolean and not exists (select 1 from jsonb_array_elements(pg_temp.seen(1) -> 'received') entry where (entry ->> 'rude')::boolean), 'words show at first, or a kind one is called rude');
create temp table told_before as select id, told from public.nudges;
update public.nudges set message = 'Move, no more shit excuses!', told = false where from_user_id = pg_temp.u(2);
update public.nudges set told = true where from_user_id <> pg_temp.u(2);
create temp table notified_before as select * from public.notifications;
delete from public.notifications;
select pg_temp.assert(exists (select 1 from jsonb_array_elements(pg_temp.seen(1) -> 'received') entry where (entry ->> 'rude')::boolean and entry ->> 'message' like '%shit%'), 'a rude one isn''t marked, or its words are gone');
select pg_temp.assert(pg_temp.told(1) @> '[{"kind": "nudge", "people": [{"name": "Friend 2", "message": ""}]}]', 'the lock screen shows it');
select pg_temp.sign_in(pg_temp.u(1));
select public.hide_nudge_words(false);
select public.hide_nudge_words(false);
select pg_temp.assert(not (pg_temp.seen(1) ->> 'hides_words')::boolean and (pg_temp.seen(2) ->> 'hides_words')::boolean, 'the switch isn''t kept, or is somebody else''s too');
delete from public.notifications;
update public.nudges set told = false where from_user_id = pg_temp.u(2);
select pg_temp.assert(pg_temp.told(1)::text like '%shit excuses%', 'the phone hides what I want to see');
select pg_temp.sign_in(pg_temp.u(1));
select public.hide_nudge_words(true);
select pg_temp.assert((pg_temp.seen(1) ->> 'hides_words')::boolean, 'it can''t be switched on again');
delete from public.notifications;
insert into public.notifications select * from notified_before;
update public.nudges set message = 'You can do it!' where from_user_id = pg_temp.u(2);
update public.nudges set told = told_before.told from told_before where told_before.id = nudges.id;

-- Reported: gone for me, and the words are in the report.
select pg_temp.seen(1) -> 'received' -> 0 ->> 'id' as reported \gset
select pg_temp.sign_in(pg_temp.u(2));
select public.report_nudge(:'reported', 'harassment') \g /dev/null
select pg_temp.assert(pg_temp.received(1) = 4, 'somebody else reported it away');
select pg_temp.sign_in(pg_temp.u(1));
select pg_temp.assert(public.report_nudge(:'reported', 'harassment') ->> 'status' = 'ok', 'a report was refused');
select pg_temp.assert(not exists (select 1 from jsonb_array_elements(pg_temp.history(1)) entry where entry ->> 'id' = :'reported'), 'a reported message stays on the page');
select pg_temp.assert(pg_temp.received(1) = 3 and exists (select 1 from public.user_reports where reporter_user_id = pg_temp.u(1) and details like 'Nudge for%You can do it%'), 'a reported message stays, or its words are lost');

-- Blocked: gone, too.
select pg_temp.sign_in(pg_temp.u(1));
select public.block_user(pg_temp.u(4)) \g /dev/null
select pg_temp.assert(pg_temp.received(1) = 2 and not exists (select 1 from jsonb_array_elements(pg_temp.seen(1) -> 'received') entry where entry ->> 'user_id' = pg_temp.u(4)::text), 'a blocked person''s message stays');
select pg_temp.assert(jsonb_array_length(pg_temp.history(1)) = 2 and pg_temp.history(1) -> 0 ? 'message' and not exists (select 1 from jsonb_array_elements(pg_temp.history(1)) entry where entry ->> 'user_id' = pg_temp.u(4)::text), 'the page misses a message, or keeps a blocked person''s');
select pg_temp.assert(pg_temp.history(2) = '[]', 'somebody else reads my messages');

-- The press ends it, and whoever nudged hears of it once.
select pg_temp.assert(pg_temp.told(2) = '[]', 'an answer came before the press');
select pg_temp.later('30 minutes');
select pg_temp.days(:'board', array[:'today'::date]);
select pg_temp.assert(pg_temp.received(1) = 0 and public.play_waiting_nudges() = 0 and pg_temp.nudge(3, :'board') = 'closed', 'it goes on after the press');
select pg_temp.assert(pg_temp.told(2) = '[{"kind": "nudged", "people": [{"name": "Friend 1"}]}]'::jsonb and pg_temp.told(2, '15 minutes') = '[]', 'the answer never came, or twice');

-- Whoever hears of check-ins hears it there, but after the evening's last look it is told the next morning.
update public.nudges set answered = false where from_user_id = pg_temp.u(2);
delete from public.notifications;
insert into public.notification_choices (user_id, checkins) values (pg_temp.u(2), true) on conflict (user_id) do update set checkins = true;
select pg_temp.assert(pg_temp.told(2) = '[]', 'one check-in was told twice');
update public.nudges set answered = false where from_user_id = pg_temp.u(2);
select pg_temp.assert(jsonb_array_length(pg_temp.told(2, '14 hours')) = 1, 'a late check-in was never told');
update public.notification_choices set checkins = false where user_id = pg_temp.u(2);

-- Switched off: nothing, also not later.
delete from public.nudges;
delete from public.notifications;
select pg_temp.days(:'board', array[]::date[]);
insert into public.notification_choices (user_id, nudge) values (pg_temp.u(1), false) on conflict (user_id) do update set nudge = false;
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'sent' and pg_temp.told(1) = '[]' and pg_temp.received(1) = 1, 'a phone with nudges off was told, or Home wasn''t');
-- An app that doesn't know the choice leaves it alone.
select pg_temp.sign_in(pg_temp.u(1));
select public.set_notification_choices(true, true, true, true, true, false);
select pg_temp.assert((select not nudge from public.notification_choices where user_id = pg_temp.u(1)), 'an older app switched nudges on again');
select public.set_notification_choices(true, true, true, true, true, false, true);
select pg_temp.assert((select nudge from public.notification_choices where user_id = pg_temp.u(1)) and pg_temp.told(1) = '[]', 'the choice wasn''t kept, or an old nudge came after it');

-- On the page for 30 days, also after the check-in, and not once the sender is hidden or nudges are off.
select pg_temp.days(:'board', array[(select (now() at time zone timezone)::date from public.devices where id = :'board')]);
select pg_temp.assert(pg_temp.received(1) = 0 and jsonb_array_length(pg_temp.history(1)) = 1, 'the page loses a message with the check-in');
update public.profiles set community_status = 'hidden' where user_id = pg_temp.u(2);
select pg_temp.assert(pg_temp.history(1) = '[]', 'a hidden sender stays on the page');
update public.profiles set community_status = 'active' where user_id = pg_temp.u(2);
update public.nudges set created_at = now() - interval '31 days';
select pg_temp.assert(pg_temp.history(1) = '[]', 'the page goes back too far');

-- Kept for 120 days.
update public.nudges set created_at = now() - interval '121 days';
select public.claim_notifications(now()) \g /dev/null
select pg_temp.assert(not exists (select 1 from public.nudges), 'a message is kept too long');

rollback;
