-- Notifications on the phone.
--
-- Fails if: anything is sent while the switch is off, one goes out twice, a
-- lost or completed week is mentioned, a board that is away causes a false
-- alarm, somebody who doesn't follow a person hears of their week, a
-- switched-off kind arrives, or anybody can read another person's phone.
-- Cheers themselves: 103_cheers.sql.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;

create function pg_temp.board(p_user uuid, p_uid text)
returns uuid language plpgsql as $$
declare
  device uuid;
begin
  perform public.register_factory_device(p_uid, p_uid || '-token');
  perform public.claim_device_for_user(p_user, p_uid);
  update public.devices set timezone = 'UTC', weekly_target = 3, recipe_id = 'weekly_goal', recipe_engine = 1 where hardware_uid = p_uid returning id into device;
  insert into public.device_runtime_snapshots (device_id, revision, history_era, current_week_start, today_row, board_days, board_hash)
  select device, 1, 1, date_trunc('week', now())::date, 0,
    (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'test';
  return device;
end;
$$;

create function pg_temp.days(p_device uuid, p_days date[])
returns void language sql as $$
  delete from public.device_day_states where device_id = p_device;
  insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
  select p_device, public.device_active_history_era(p_device), day, true, now(), 'device' from unnest(p_days) day;
$$;

-- What a person gets at that moment, as kinds. Boards count as heard from unless said otherwise.
create function pg_temp.at(p_user uuid, p_at timestamptz, p_seen interval default '1 minute')
returns text language plpgsql as $$
declare
  answer jsonb;
begin
  update public.devices set last_seen_at = p_at - p_seen;
  answer := public.claim_notifications(p_at);
  return coalesce((
    select string_agg(entries ->> 'kind', ',' order by entries ->> 'kind') from jsonb_array_elements(answer) entries
    join public.notifications sent on sent.id = (entries ->> 'id')::uuid and sent.user_id = p_user
  ), '');
end;
$$;

\set ana '10200000-0000-4000-8000-000000000001'
\set ben '10200000-0000-4000-8000-000000000002'
\set cleo '10200000-0000-4000-8000-000000000003'
\set phone_a 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
\set phone_b 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

insert into auth.users (id, email) values
  (:'ana', 'test-push-ana@example.invalid'), (:'ben', 'test-push-ben@example.invalid'), (:'cleo', 'test-push-cleo@example.invalid');
update public.profiles set display_name = 'Ana' where user_id = :'ana';
update public.profiles set display_name = 'Ben' where user_id = :'ben';
update public.community_settings set community_enabled = true where id;
-- Also on a copy of a database where sending is on.
update public.notification_settings set enabled = false;
select pg_temp.board(:'ana', 'AO_T102_0001') as ana_board \gset
select pg_temp.board(:'ben', 'AO_T102_0002') as ben_board \gset

-- This week's Sunday and the Monday after it.
select date_trunc('week', now())::date + 6 as sunday \gset
select (:'sunday'::date + time '19:05') at time zone 'UTC' as evening, (:'sunday'::date + time '10:05') at time zone 'UTC' as morning \gset

-- ---------------------------------------------------------------------------
-- Phones and choices
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(:'ana');
set local role authenticated;
select public.register_notification_phone(:'phone_a', 'studio.addone', false, 'UTC');
select pg_temp.assert(public.get_notification_choices() = '{"available": false, "week": true, "people": true, "cheer": true, "restart": true, "followers": true, "checkins": false, "nudge": true}'::jsonb, 'the first choices are wrong');
do $$ begin
  perform 1 from public.notification_phones;
  raise exception 'TEST FAILED: a person can read phones';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.claim_notifications(now());
  raise exception 'TEST FAILED: a person can claim notifications';
exception when insufficient_privilege then null; end $$;
reset role;

-- ---------------------------------------------------------------------------
-- The week
-- ---------------------------------------------------------------------------

select pg_temp.days(:'ana_board', array[:'sunday'::date - 5, :'sunday'::date - 3]);
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'something was sent while notifications are off');
update public.notification_settings set enabled = true, cheers = true;
select pg_temp.assert(pg_temp.at(:'ana', :'evening'::timestamptz - interval '1 day') = '', 'the week was mentioned on a Saturday');
select pg_temp.assert(pg_temp.at(:'ana', :'evening'::timestamptz - interval '1 hour') = '', 'the week was mentioned too early');
select pg_temp.assert(pg_temp.at(:'ana', :'evening', '1 hour') = '', 'a board that is away caused a false alarm');
select pg_temp.days(:'ana_board', array[:'sunday'::date - 5]);
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'a week that can''t be completed any more was mentioned');
select pg_temp.days(:'ana_board', array[:'sunday'::date - 5, :'sunday'::date - 3, :'sunday'::date]);
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'a completed week was mentioned');
select pg_temp.days(:'ana_board', array[:'sunday'::date - 5, :'sunday'::date]);
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'one was sent although today is done');
select pg_temp.days(:'ana_board', array[:'sunday'::date - 5, :'sunday'::date - 3]);
update public.devices set recipe_id = 'simple' where id = :'ana_board';
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'a board without a goal has a week to save');
update public.devices set recipe_id = 'weekly_goal' where id = :'ana_board';
insert into public.notification_choices (user_id, week) values (:'ana', false);
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'a kind that is switched off was sent');
delete from public.notification_choices;
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = 'week', 'one press away on Sunday evening, and nothing came');
select pg_temp.assert(pg_temp.at(:'ana', :'evening'::timestamptz + interval '5 minutes') = '', 'the same notification went out twice');

-- Two that led to nothing: quiet.
insert into public.notifications (user_id, kind, local_date) values (:'ana', 'week', :'sunday'::date - 7), (:'ana', 'week', :'sunday'::date - 14);
delete from public.notifications where local_date = :'sunday'::date;
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'it goes on although two led to nothing');
select pg_temp.days(:'ana_board', array[:'sunday'::date - 7, :'sunday'::date - 5, :'sunday'::date - 3]);
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = 'week', 'it stays quiet although one helped');
delete from public.notifications;

-- With a goal of one day, a board nobody uses is silent.
update public.devices set weekly_target = 1 where id = :'ana_board';
delete from public.board_weekly_target_changes where board_id = (select board_id from public.devices where id = :'ana_board');
select pg_temp.days(:'ana_board', array[:'sunday'::date - 30]);
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'an unused board was mentioned');
-- Days of the habit before the one that is on now: neither "in use" nor "pressed today".
select pg_temp.days(:'ana_board', array[:'sunday'::date - 10]);
update public.device_day_states set history_era = history_era + 1 where device_id = :'ana_board';
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = '', 'an earlier habit made a new one look used');
select pg_temp.days(:'ana_board', array[:'sunday'::date - 10, :'sunday'::date]);
update public.device_day_states set history_era = history_era + 1 where device_id = :'ana_board' and local_date = :'sunday'::date;
select pg_temp.assert(pg_temp.at(:'ana', :'evening') = 'week', 'today''s press for an earlier habit kept the message back');
delete from public.notifications;
update public.devices set weekly_target = 3 where id = :'ana_board';

-- ---------------------------------------------------------------------------
-- People and cheers
-- ---------------------------------------------------------------------------

select pg_temp.days(:'ben_board', array[:'sunday'::date - 5, :'sunday'::date - 4, :'sunday'::date - 3]);
select pg_temp.assert(pg_temp.at(:'ana', :'morning') = '', 'the week of somebody Ana doesn''t follow was sent');

select pg_temp.sign_in(:'ben');
select public.set_my_boards_shown(true) \g /dev/null
select public.register_notification_phone(:'phone_b', 'studio.addone', false, 'UTC');
select pg_temp.sign_in(:'ana');
select public.follow_person(:'ben') \g /dev/null
-- Ana's follow is no news here: new followers come further down.
update public.board_follows set created_at = now() - interval '9 days' where follower_user_id = :'ana';

select pg_temp.assert(pg_temp.at(:'ana', :'morning'::timestamptz - interval '1 hour') = '', 'people came too early');
select pg_temp.assert(pg_temp.at(:'ana', :'morning') = 'people', 'Ben completed the week, and Ana heard nothing');
select pg_temp.assert((select about -> 'people' -> 0 ->> 'user_id' = :'ben' and not about::text like '%Ben%' from public.notifications where kind = 'people'), 'it isn''t written down who was named, or the name is');
select pg_temp.assert(pg_temp.at(:'ana', :'morning'::timestamptz + interval '5 minutes') = '', 'people went out twice');
-- After a fresh start on Monday there is only room for the person's own week.
delete from public.notifications;
insert into public.notifications (user_id, kind, local_date) values (:'ana', 'restart', :'sunday'::date - 6);
select pg_temp.assert(pg_temp.at(:'ana', :'morning') = '', 'three could come in one week');
delete from public.notifications;
select pg_temp.assert(pg_temp.at(:'ana', :'morning') = 'people', 'without a fresh start, people must come');
select pg_temp.days(:'ben_board', array[:'sunday'::date - 5, :'sunday'::date - 4, :'sunday'::date - 3]);
select pg_temp.assert(pg_temp.at(:'ana', :'morning'::timestamptz + interval '7 days') = '', 'the same week was named again a week later');

-- Cheers: gathered, by day, once a day.
delete from public.notifications;
insert into public.cheers (from_user_id, to_user_id, for_day) values (:'ana', :'ben', :'sunday'::date - 10), (:'ana', :'ben', :'sunday'::date - 3);
select pg_temp.assert(pg_temp.at(:'ben', date_trunc('day', now()) + interval '3 hours') = '', 'a cheer came at night');
select pg_temp.assert(coalesce((
  select jsonb_array_length(entries -> 'people') = 1 and entries -> 'people' -> 0 ->> 'name' = 'Ana'
  from jsonb_array_elements(public.claim_notifications(date_trunc('day', now()) + interval '8 hours 5 minutes')) entries where entries ->> 'kind' = 'cheer'
), false), 'Ben heard nothing of the cheer, or Ana was named twice');
select pg_temp.assert((select count(*) = 2 and bool_and(told) from public.cheers), 'a cheer stayed untold');
select pg_temp.assert(pg_temp.at(:'ben', date_trunc('day', now()) + interval '9 hours') = '', 'the cheer went out twice');

-- Seen in the app: nothing to tell. While cheers are off: nothing either, and it doesn't come later.
delete from public.cheers;
delete from public.notifications;
insert into public.cheers (from_user_id, to_user_id, for_day, seen) values (:'ana', :'ben', :'sunday'::date - 3, true);
select pg_temp.assert(pg_temp.at(:'ben', date_trunc('day', now()) + interval '9 hours') = '', 'a cheer seen in the app was told');
delete from public.cheers;
insert into public.cheers (from_user_id, to_user_id, for_day) values (:'ana', :'ben', :'sunday'::date - 3);
update public.notification_settings set cheers = false;
select pg_temp.assert(pg_temp.at(:'ben', date_trunc('day', now()) + interval '9 hours') = '', 'a cheer was told while cheers are off');
update public.notification_settings set cheers = true;
select pg_temp.assert(pg_temp.at(:'ben', date_trunc('day', now()) + interval '10 hours') = '', 'a cheer from before was told after all');

-- A cheer from long ago isn't told to somebody who allows notifications only now.
delete from public.cheers;
delete from public.notifications;
insert into public.cheers (from_user_id, to_user_id, for_day, created_at) values (:'ana', :'ben', :'sunday'::date - 100, now() - interval '100 days');
select pg_temp.assert(pg_temp.at(:'ben', date_trunc('day', now()) + interval '8 hours 5 minutes') = '', 'an old cheer was told');

-- New followers: unless somebody switched them off. Check-ins: only for those who ask for them.
delete from public.cheers;
delete from public.notifications;
update public.board_follows set source = 'community', created_at = now() where follower_user_id = :'ana';
select date_trunc('day', now()) + interval '13 hours' as noon \gset
select pg_temp.days(:'ben_board', array[(:'noon'::timestamptz at time zone 'UTC')::date]);
select pg_temp.sign_in(:'ben');
select public.set_notification_choices(true, true, true, true, false, false);
select pg_temp.assert(pg_temp.at(:'ana', :'noon') = '' and pg_temp.at(:'ben', :'noon') = '', 'somebody who didn''t ask heard of a check-in, or of a follower after switching that off');
-- Never touched: on.
delete from public.notification_choices where user_id = :'ben';
select pg_temp.sign_in(:'ana');
select public.set_notification_choices(true, true, true, true, false, true);
select pg_temp.assert(pg_temp.at(:'ana', :'noon'::timestamptz - interval '12 hours') = '', 'a check-in came at night');
select pg_temp.assert(pg_temp.at(:'ana', :'noon') = 'checkins', 'Ana heard nothing of the check-in');
select pg_temp.assert((select count(*) = 1 from public.notifications where user_id = :'ben' and kind = 'followers' and about -> 'people' -> 0 ->> 'user_id' = :'ana'), 'Ben heard nothing of the new follower');
select public.claim_notifications(:'noon'::timestamptz + interval '2 hours') \g /dev/null
select pg_temp.assert((select count(*) = 2 from public.notifications), 'a check-in or a follower was told twice');
-- One an hour: what comes sooner waits.
update public.notifications set about = '{"people": []}'::jsonb;
select public.claim_notifications(:'noon'::timestamptz + interval '50 minutes') \g /dev/null
select pg_temp.assert((select count(*) = 2 from public.notifications), 'a second one came within the hour');
select public.claim_notifications(:'noon'::timestamptz + interval '61 minutes') \g /dev/null
select pg_temp.assert((select count(*) = 4 from public.notifications), 'what waited never came');

-- Blocked: no word of each other.
delete from public.cheers;
delete from public.notifications;
select pg_temp.sign_in(:'ben');
select public.block_user(:'ana') \g /dev/null
select pg_temp.sign_in(:'ana');
select pg_temp.assert(pg_temp.at(:'ana', :'morning') = '', 'a blocked person heard of the week');
select pg_temp.assert(pg_temp.at(:'ana', :'noon') = '' and pg_temp.at(:'ben', :'noon') = '', 'a blocked person heard of a check-in or a follower');

-- ---------------------------------------------------------------------------
-- A way back
-- ---------------------------------------------------------------------------

select (:'sunday'::date + 1 + time '09:05') at time zone 'UTC' as monday \gset
select pg_temp.days(:'ana_board', array[:'sunday'::date - 5]);
select pg_temp.assert(pg_temp.at(:'ana', :'monday') = '', 'a way back after one week');
select pg_temp.days(:'ana_board', array[:'sunday'::date - 20]);
update public.device_day_states set history_era = history_era + 1 where device_id = :'ana_board';
select pg_temp.assert(pg_temp.at(:'ana', :'monday') = '', 'the days of an earlier habit called somebody back');
update public.device_day_states set history_era = history_era - 1 where device_id = :'ana_board';
select pg_temp.assert(pg_temp.at(:'ana', :'monday') = 'restart', 'two quiet weeks and no way back');
select pg_temp.assert(pg_temp.at(:'ana', :'monday'::timestamptz + interval '7 days') = '', 'the way back came a second time');
delete from public.notifications;
select pg_temp.days(:'ana_board', array[:'sunday'::date - 90]);
select pg_temp.assert(pg_temp.at(:'ana', :'monday') = '', 'somebody long gone was called back');

-- ---------------------------------------------------------------------------
-- Leaving
-- ---------------------------------------------------------------------------

select public.forget_notification_phone(:'phone_b');
select pg_temp.assert((select count(*) = 1 from public.notification_phones where token = :'phone_b'), 'somebody else''s phone was removed');
insert into public.account_deletion_requests (user_id, status) values (:'ana', 'pending');
select pg_temp.assert((select count(*) = 0 from public.notification_phones where user_id = :'ana'), 'a deleted account keeps its phone');

-- Cleaning up goes on while notifications are off.
update public.notification_settings set enabled = false;
update public.notification_phones set seen_at = now() - interval '181 days';
delete from public.cheers;
insert into public.cheers (from_user_id, to_user_id, for_day, created_at) values (:'ben', :'cleo', :'sunday'::date - 121, now() - interval '121 days');
insert into public.notifications (user_id, kind, local_date, claimed_at) values (:'ben', 'week', :'sunday'::date - 121, now() - interval '121 days');
select public.claim_notifications(now()) \g /dev/null
select pg_temp.assert((select count(*) from public.notification_phones) + (select count(*) from public.cheers) + (select count(*) from public.notifications where local_date < :'sunday'::date - 120) = 0, 'old records stay while notifications are off');

-- One pass for all runs, until it is 40 minutes old or the key is another.
select public.keep_notification_pass('KEY1', 'pass-1');
select pg_temp.assert(public.get_notification_pass('KEY1') = 'pass-1' and public.get_notification_pass('KEY2') is null, 'the pass isn''t kept for its key');
update public.notification_pass set made_at = now() - interval '41 minutes';
select pg_temp.assert(public.get_notification_pass('KEY1') is null, 'an old pass is still used');
set local role authenticated;
do $$ begin
  perform public.get_notification_pass('KEY1');
  raise exception 'TEST FAILED: a person can read the pass';
exception when insufficient_privilege then null; end $$;
reset role;

rollback;
