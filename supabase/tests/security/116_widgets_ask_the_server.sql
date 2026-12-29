-- The widgets ask the server (20270102100000).
--
-- Fails if: a key is given or taken while this is off; a key reads another
-- person's boards, or still reads after its sign-in is gone; the answer holds
-- the board's own password; anybody but the server can read or claim; a phone
-- isn't told of a press, a nudge or a cheer, is told twice, or is told of what
-- its widget already read or of the day that simply ended; more phones than the
-- limit get a key; or two timers use two of Apple's passes at once.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;
create function pg_temp.sign_in(p_user uuid, p_session uuid default null)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated', 'session_id', p_session)::text end, true);
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('11600000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
create function pg_temp.key(p_number integer) returns text language sql immutable as $$ select lpad(p_number::text, 64, 'a'); $$;
create function pg_temp.token(p_number integer) returns text language sql immutable as $$ select lpad(p_number::text, 64, 'b'); $$;
create function pg_temp.told() returns text[] language sql as $$
  select coalesce(array_agg(phone ->> 'token' order by phone ->> 'token'), '{}') from jsonb_array_elements(public.claim_widget_updates(now() + interval '11 seconds')) phone;
$$;

insert into auth.users (id, email) select pg_temp.u(n), 'widget' || n || '@example.com' from generate_series(1, 3) n;
insert into auth.sessions (id, user_id) select pg_temp.u(100 + n), pg_temp.u(n) from generate_series(1, 3) n;
insert into public.profiles (user_id, display_name) select pg_temp.u(n), 'Person ' || n from generate_series(1, 3) n
on conflict (user_id) do update set display_name = excluded.display_name;

create temp table boards_of (person integer, device uuid, board uuid, today date);
do $$
declare
  n integer;
  device uuid;
begin
  for n in 1..2 loop
    perform pg_temp.sign_in(null);
    perform public.register_factory_device('widget-board-' || n, 'widget-token-' || n);
    perform pg_temp.sign_in(pg_temp.u(n), pg_temp.u(100 + n));
    perform public.claim_device_for_user(pg_temp.u(n), 'widget-board-' || n);
    update public.devices set timezone = 'UTC', day_reset_time = '00:00', last_seen_at = now() where hardware_uid = 'widget-board-' || n returning id into device;
    insert into boards_of select n, devices.id, devices.board_id, (now() at time zone 'UTC')::date from public.devices devices where devices.id = device;
  end loop;
end;
$$;

-- Off: no key, no answer, nothing sent.
update public.notification_settings set widgets = false;
select pg_temp.sign_in(pg_temp.u(1), pg_temp.u(101));
select pg_temp.assert(not public.keep_widget_phone(pg_temp.key(1), 'studio.addone', false, 'UTC'), 'a key was taken while this is off');
select pg_temp.assert(public.claim_widget_updates(now()) is null, 'something is sent while this is off');

update public.notification_settings set widgets = true, enabled = true, cheers = true;
select pg_temp.assert(public.keep_widget_phone(pg_temp.key(1), 'studio.addone', false, 'America/Los_Angeles'), 'person 1 got no key');
select pg_temp.sign_in(pg_temp.u(2), pg_temp.u(102));
select pg_temp.assert(public.keep_widget_phone(pg_temp.key(2), 'studio.addone', false, 'UTC'), 'person 2 got no key');
select pg_temp.sign_in(null);
select pg_temp.assert((select count(*) = 0 from public.widget_phones where key_hash like '%aaaaaaaa%'), 'the key itself is stored');

-- The limit counts for new phones only.
update public.notification_settings set widget_phones_max = 2;
select pg_temp.sign_in(pg_temp.u(3), pg_temp.u(103));
select pg_temp.assert(not public.keep_widget_phone(pg_temp.key(3), 'studio.addone', false, 'UTC'), 'a phone above the limit got a key');
select pg_temp.sign_in(pg_temp.u(2), pg_temp.u(102));
select pg_temp.assert(public.keep_widget_phone(pg_temp.key(2), 'studio.addone', false, 'UTC'), 'a phone it has lost its key to the limit');
select pg_temp.sign_in(null);

-- What one key reads.
create temp table answers as select public.read_widget(pg_temp.key(1), pg_temp.token(1)) as answer;
select pg_temp.assert(answer ->> 'timezone' = 'America/Los_Angeles', 'the time zone is missing') from answers;
select pg_temp.assert(jsonb_array_length(answer -> 'memberships') = 1 and answer -> 'memberships' -> 0 ->> 'device_id' = (select device::text from boards_of where person = 1), 'not exactly the own board') from answers;
select pg_temp.assert(jsonb_array_length(answer -> 'metrics') = 1 and answer -> 'metrics' -> 0 ->> 'device_id' = (select device::text from boards_of where person = 1), 'not exactly the own numbers') from answers;
select pg_temp.assert(answer::text not like '%device_auth_token_hash%' and answer::text not like '%hardware_uid%' and answer::text not like '%widget-token%', 'the answer holds a secret of the board') from answers;
select pg_temp.assert(public.read_widget(pg_temp.key(9), null) is null, 'an unknown key reads something');
select pg_temp.assert(not public.widget_sign_in_ended(pg_temp.key(1)), 'a good key counts as ended');
select pg_temp.assert(auth.uid() is null, 'the call left somebody signed in');

-- Read just now: no news. A press is, once.
select public.read_widget(pg_temp.key(2), pg_temp.token(2));
select pg_temp.assert(pg_temp.told() = '{}', 'told of what it read');
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select device, public.device_active_history_era(device), today, true, now(), 'device' from boards_of where person = 1;
-- Its widget asked seconds ago and wouldn't ask again: it stays news for the next run.
select pg_temp.assert(public.claim_widget_updates(now()) = '[]', 'told too early');
select pg_temp.assert(pg_temp.told() = array[pg_temp.token(1)], 'not told of a press');
select pg_temp.assert(pg_temp.told() = '{}', 'told twice of a press');

-- A cheer for that day; one for yesterday is none.
insert into public.cheers (from_user_id, to_user_id, board_id, for_day, color, created_at)
select pg_temp.u(2), pg_temp.u(1), board, today - 1, 1, now() - interval '5 minutes' from boards_of where person = 1;
select pg_temp.assert(pg_temp.told() = '{}', 'told of a cheer for yesterday');
insert into public.cheers (from_user_id, to_user_id, board_id, for_day, color)
select pg_temp.u(2), pg_temp.u(1), board, today, 2 from boards_of where person = 1;
select pg_temp.assert(pg_temp.told() = array[pg_temp.token(1)], 'not told of a cheer');
select pg_temp.assert((public.read_widget(pg_temp.key(1)) -> 'cheers' -> 0) @> '{"name":"Person 2","color":2}', 'the cheer is missing in the answer');
select pg_temp.assert(public.read_widget(pg_temp.key(2)) -> 'cheers' = '[]', 'somebody else reads the cheer');

-- Taken back is news, the end of the day isn't.
delete from public.device_day_states where device_id = (select device from boards_of where person = 1);
select pg_temp.assert(pg_temp.told() = array[pg_temp.token(1)], 'not told that a day was taken back');
update public.widget_phones set known = array[((now() at time zone 'UTC')::date - 1) || ' done x'] where push_token = pg_temp.token(2);
select pg_temp.assert(pg_temp.told() = '{}', 'told that the day ended');

-- A nudge.
update public.notification_settings set nudge_trial = array[pg_temp.u(2), pg_temp.u(1)];
insert into public.nudge_readers (user_id) values (pg_temp.u(1)) on conflict do nothing;
insert into public.device_memberships (device_id, user_id, role, status)
select boards_of.device, pg_temp.u(3 - boards_of.person), 'viewer', 'approved' from boards_of;
insert into public.nudges (from_user_id, to_user_id, board_id, history_era, for_day, message, color)
select pg_temp.u(2), pg_temp.u(1), board, public.device_active_history_era(device), today, 'Come on', 3 from boards_of where person = 1;
select pg_temp.assert(pg_temp.told() = array[pg_temp.token(1)], 'not told of a nudge');
select pg_temp.assert((public.read_widget(pg_temp.key(1)) -> 'nudges' -> 0) @> '{"name":"Person 2","color":3}', 'the nudge is missing in the answer');
select pg_temp.assert(public.read_widget(pg_temp.key(1))::text not like '%Come on%', 'the words of the nudge leave the server');
-- Following a board doesn't bring it into the widgets.
select pg_temp.assert(jsonb_array_length(public.read_widget(pg_temp.key(2)) -> 'memberships') = 1, 'a followed board is read');

-- The same phone, somebody else: the old address no longer counts for the first person.
select public.read_widget(pg_temp.key(2), pg_temp.token(1));
select pg_temp.assert((select count(*) = 1 from public.widget_phones where push_token = pg_temp.token(1) and user_id = pg_temp.u(2)), 'one address for two people');
select public.drop_widget_tokens(array[pg_temp.token(1)]);
select pg_temp.assert((select count(*) = 0 from public.widget_phones where push_token = pg_temp.token(1)), 'a dead address stays');

-- The sign-in ends: so does the key, and the row goes.
delete from auth.sessions where id = pg_temp.u(101);
select pg_temp.assert(public.read_widget(pg_temp.key(1)) is null, 'a key outlives its sign-in');
select pg_temp.assert(public.widget_sign_in_ended(pg_temp.key(1)), 'its widgets go on');
update public.notification_settings set widgets = false;
select pg_temp.assert(not public.widget_sign_in_ended(pg_temp.key(1)), 'switched off, widgets are emptied');
update public.notification_settings set widgets = true;
select public.claim_widget_updates(now());
select pg_temp.assert((select count(*) = 0 from public.widget_phones where user_id = pg_temp.u(1)), 'a phone outlives its sign-in');

-- Apple's pass: the first of two counts for both, until it is old or for another key.
delete from public.notification_pass;
select pg_temp.assert(public.keep_notification_pass('K1', 'first') = 'first' and public.keep_notification_pass('K1', 'second') = 'first', 'two passes at once');
update public.notification_pass set made_at = now() - interval '21 minutes';
select pg_temp.assert(public.keep_notification_pass('K1', 'third') = 'third', 'an old pass stays');
select pg_temp.assert(public.keep_notification_pass('K2', 'fourth') = 'fourth', 'a pass for another key is used');

-- Who may call what.
select pg_temp.assert(not has_function_privilege(role, call, 'execute'), role || ' may call ' || call)
from unnest(array['anon', 'authenticated']) role,
  unnest(array['public.read_widget(text, text, timestamptz)', 'public.claim_widget_updates(timestamptz)', 'public.widget_news(uuid, timestamptz)', 'public.drop_widget_tokens(text[])', 'public.keep_notification_pass(text, text)', 'public.widget_sign_in_ended(text)']) call;
select pg_temp.assert(not has_function_privilege('anon', 'public.keep_widget_phone(text, text, boolean, text)', 'execute'), 'anybody can keep a key');
select pg_temp.assert(not has_table_privilege(role, 'public.widget_phones', 'select'), role || ' reads the phones') from unnest(array['anon', 'authenticated']) role;

rollback;
