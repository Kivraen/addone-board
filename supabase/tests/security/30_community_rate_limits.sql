-- C1. Every community rate limit refuses, and refused attempts count.
--
-- The limits are lowered in community_settings for this test (the values
-- live there, not in code). Fails if: search, person pages, Everyone pages,
-- follows and requests (community and share code), pending outgoing
-- requests, the following cap, handle attempts, handle changes, reports, or
-- the re-request cooldown let a call through past its limit; a refused
-- follow does not count; one person files two open reports for one reason;
-- three reporters do not hide a person; old rate-limit rows are not purged.
-- Security review finding 9: Everyone pages by (last_activity_at, id) from
-- the partial index of public boards, a snapshot moves a public board up,
-- and the keyset cursor neither repeats nor skips a board.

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

create function pg_temp.try_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text := 'ok';
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    execute p_sql;
  exception when others then
    result := sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.u(p_n integer)
returns uuid language sql immutable as $$
  select ('30000000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
$$;

update public.community_settings set
  search_per_hour = 2,
  everyone_pages_per_hour = 1,
  follow_actions_per_day = 3,
  max_pending_outgoing_requests = 1,
  max_following_boards = 1,
  handle_attempts_per_hour = 3,
  reports_per_day = 2;

-- 01 caller; 02 and 03 own public boards; 04 and 05 own by-request boards;
-- 06-09 reporters and a reported person; 10 share-code caller.
-- Accounts a month old, so reporters count towards the automatic hide (36
-- covers who counts).
insert into auth.users (id, email, aud, role, created_at)
select pg_temp.u(n), 't30-' || n || '@example.test', 'authenticated', 'authenticated', now() - interval '30 days'
from generate_series(1, 10) n;

do $$
declare
  n integer;
  device_id uuid;
begin
  for n in 1..10 loop
    perform pg_temp.sign_in(pg_temp.u(n));
    set local role authenticated;
    perform public.join_community('t30_p' || n, 'Person ' || n, true);
    reset role;
  end loop;

  for n in 2..5 loop
    select r.id into device_id from public.register_factory_device('AO_T30_000' || n, 't30-token-' || n) r;
    perform public.claim_device_for_user(pg_temp.u(n), 'AO_T30_000' || n);
    perform pg_temp.sign_in(pg_temp.u(n));
    set local role authenticated;
    perform public.set_board_visibility(device_id, case when n <= 3 then 'public' else 'by_request' end::public.board_visibility);
    reset role;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Search and person pages share 2 an hour; Everyone 1 an hour
-- ---------------------------------------------------------------------------

select pg_temp.try_as(pg_temp.u(1), $$select * from public.search_community('t30')$$) as s1 \gset
select pg_temp.try_as(pg_temp.u(1), $$select public.get_community_person('t30_p2')$$) as s2 \gset
select pg_temp.try_as(pg_temp.u(1), $$select * from public.search_community('t30')$$) as s3 \gset
select pg_temp.try_as(pg_temp.u(1), $$select * from public.list_community_boards()$$) as e1 \gset
select pg_temp.try_as(pg_temp.u(1), $$select * from public.list_community_boards()$$) as e2 \gset
select pg_temp.assert(:'s1' = 'ok' and :'s2' = 'ok' and :'s3' like '54000%', 'search or person pages are not limited: ' || :'s3');
select pg_temp.assert(:'e1' = 'ok' and :'e2' like '54000%', 'Everyone pages are not limited: ' || :'e2');

-- ---------------------------------------------------------------------------
-- Follows: the following cap (1), pending requests (1), then 3 a day
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(pg_temp.u(1));
set local role authenticated;
select public.follow_person(pg_temp.u(2)) ->> 'status' as f1 \gset
select public.follow_person(pg_temp.u(3)) ->> 'status' as f2 \gset
select public.follow_person(pg_temp.u(4)) ->> 'status' as f3 \gset
select public.follow_person(pg_temp.u(5)) ->> 'status' as f4 \gset
reset role;
select pg_temp.assert(:'f1' = 'following' and :'f2' = 'following_limit', 'the following cap did not refuse: ' || :'f1' || ' / ' || :'f2');
select pg_temp.assert(:'f3' = 'requested', 'setup: the first request failed: ' || :'f3');
select pg_temp.assert(:'f4' = 'rate_limited', 'the daily follow limit did not refuse the fourth call (refused calls must count): ' || :'f4');

-- Pending requests (fresh caller with room in the daily limit).
select pg_temp.sign_in(pg_temp.u(6));
set local role authenticated;
select public.follow_person(pg_temp.u(4)) ->> 'status' as r1 \gset
select public.follow_person(pg_temp.u(5)) ->> 'status' as r2 \gset
reset role;
select pg_temp.assert(:'r1' = 'requested' and :'r2' = 'request_limit', 'the pending request cap did not refuse: ' || :'r1' || ' / ' || :'r2');

-- Unknown ids count too: three made-up ids, then a real one is refused.
select pg_temp.sign_in(pg_temp.u(7));
set local role authenticated;
select string_agg(public.follow_person(('30000000-0000-4000-8000-00000000009' || n)::uuid) ->> 'status', ',') as probes
from generate_series(1, 3) n \gset
select public.follow_person(pg_temp.u(2)) ->> 'status' as after_probes \gset
reset role;
select pg_temp.assert(:'probes' = 'unavailable,unavailable,unavailable' and :'after_probes' = 'rate_limited',
  'probing with made-up ids is not counted: ' || :'probes' || ' then ' || :'after_probes');

-- Share-code requests count against the same daily limit.
select id as code_device from public.devices where hardware_uid = 'AO_T30_0002' \gset
insert into public.device_share_codes (device_id, code) values (:'code_device', 'THIRTYAA')
on conflict (device_id) do update set code = excluded.code, is_active = true, expires_at = null;
insert into public.community_actions (user_id, action)
select pg_temp.u(10), 'follow' from generate_series(1, 3);
select pg_temp.try_as(pg_temp.u(10), $$select public.request_device_view_access('THIRTYAA')$$) as code_limited \gset
select pg_temp.assert(:'code_limited' like '%Too many requests%', 'a share-code request past the daily limit went through: ' || :'code_limited');

-- ---------------------------------------------------------------------------
-- Cooldown: refused for 30 days after a decline, allowed after
-- ---------------------------------------------------------------------------

update public.community_settings set follow_actions_per_day = 100, max_pending_outgoing_requests = 100;
select pg_temp.sign_in(pg_temp.u(4));
set local role authenticated;
select public.decline_follow_request(pg_temp.u(6)) ->> 'status' as declined \gset
reset role;
select pg_temp.sign_in(pg_temp.u(6));
set local role authenticated;
select public.follow_person(pg_temp.u(4)) ->> 'status' as in_cooldown \gset
reset role;
update public.follow_declines set declined_at = now() - interval '31 days' where requester_user_id = pg_temp.u(6);
select pg_temp.sign_in(pg_temp.u(6));
set local role authenticated;
select public.follow_person(pg_temp.u(4)) ->> 'status' as after_cooldown \gset
reset role;
select pg_temp.assert(:'in_cooldown' = 'unavailable' and :'after_cooldown' = 'requested', 'the re-request cooldown is wrong: ' || :'in_cooldown' || ' / ' || :'after_cooldown');

-- ---------------------------------------------------------------------------
-- Handle attempts (3 an hour) and one handle change per 30 days
-- ---------------------------------------------------------------------------

-- Person 8 used one attempt to join.
select pg_temp.sign_in(pg_temp.u(8));
set local role authenticated;
select public.update_community_profile('t30_renamed', null) ->> 'status' as h1 \gset
select public.update_community_profile('t30_again', null) ->> 'status' as h2 \gset
select public.update_community_profile('t30_third', null) ->> 'status' as h3 \gset
reset role;
select pg_temp.assert(:'h1' = 'ok' and :'h2' = 'handle_change_too_soon' and :'h3' = 'rate_limited',
  'handle changes or attempts are not limited: ' || :'h1' || ' / ' || :'h2' || ' / ' || :'h3');

-- ---------------------------------------------------------------------------
-- Reports: 2 a day, one open per reason, three reporters hide
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(pg_temp.u(6));
set local role authenticated;
select public.report_user(pg_temp.u(9), 'spam') ->> 'status' as rep1 \gset
select public.report_user(pg_temp.u(9), 'spam') ->> 'status' as rep2 \gset
select public.report_user(pg_temp.u(9), 'harassment') ->> 'status' as rep3 \gset
reset role;
select pg_temp.assert(:'rep1' = 'ok' and :'rep2' = 'ok' and :'rep3' = 'rate_limited', 'reports are not limited per day: ' || :'rep3');
select pg_temp.assert(
  (select count(*) from public.user_reports where reporter_user_id = pg_temp.u(6) and reported_user_id = pg_temp.u(9)) = 1,
  'one person filed two open reports for the same reason'
);
select pg_temp.assert(
  (select notify_state from public.user_reports where reporter_user_id = pg_temp.u(6)) = 'pending',
  'a report was not queued for the support email'
);

select pg_temp.sign_in(pg_temp.u(7));
set local role authenticated;
select public.report_user(pg_temp.u(9), 'hate') ->> 'status' as rep4 \gset
reset role;
select pg_temp.assert((select community_status from public.profiles where user_id = pg_temp.u(9)) = 'active', 'two reporters already hid a person');
select pg_temp.sign_in(pg_temp.u(8));
set local role authenticated;
select public.report_user(pg_temp.u(9), 'other', 'third') ->> 'status' as rep5 \gset
reset role;
select pg_temp.assert(
  (select community_status from public.profiles where user_id = pg_temp.u(9)) = 'hidden'
  and (select count(*) from public.community_moderation_log where user_id = pg_temp.u(9) and action = 'auto_hide') = 1,
  'three reporters did not hide the person'
);
update public.community_settings set search_per_hour = 100;
select pg_temp.sign_in(pg_temp.u(6));
set local role authenticated;
select count(*) as hidden_found from public.search_community('t30_p9') \gset
select public.get_community_person('t30_p9') is not null as hidden_by_link \gset
reset role;
select pg_temp.assert(:hidden_found = 0 and :'hidden_by_link' = 't', 'a hidden person is still in search, or no longer reachable by link');

-- ---------------------------------------------------------------------------
-- Everyone pages from an index (finding 9)
-- ---------------------------------------------------------------------------

-- Everyone leaves out boards with no lit day (80), so both boards get one.
select pg_temp.sign_in(null);
set local role anon;
select public.upload_device_runtime_snapshot('AO_T30_000' || n, 't30-token-' || n, 1,
  date_trunc('week', current_date)::date, 0,
  (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21))) is not null as lit
from generate_series(2, 3) n;
reset role;
-- Hours ago, so the snapshot further down is a later one.
update public.devices set last_snapshot_at = now() - interval '3 hours' where hardware_uid like 'AO_T30_%';

update public.community_settings set everyone_pages_per_hour = 100, everyone_page_size = 1;
update public.boards set last_activity_at = now() - interval '1 hour' where owner_user_id = pg_temp.u(2);
update public.boards set last_activity_at = now() - interval '2 hours' where owner_user_id = pg_temp.u(3);

-- 06 follows nobody, so nothing is put first (80 covers that).
select pg_temp.sign_in(pg_temp.u(6));
set local role authenticated;
select board_id as page1_board, owner_user_id as page1_owner, last_activity_at as page1_at from public.list_community_boards() \gset
select board_id as page2_board, owner_user_id as page2_owner, last_activity_at as page2_at from public.list_community_boards(:'page1_at', :'page1_board') \gset
select count(*) as page3 from public.list_community_boards(:'page2_at', :'page2_board') \gset
reset role;
select pg_temp.assert(:'page1_owner' = pg_temp.u(2)::text and :'page2_owner' = pg_temp.u(3)::text and :page3 = 0,
  'Everyone keyset paging repeats, skips or misorders boards: ' || :'page1_owner' || ', ' || :'page2_owner' || ', then ' || :page3);

-- A snapshot moves the public board up.
select pg_temp.sign_in(null);
set local role anon;
select revision as rev from public.upload_device_runtime_snapshot('AO_T30_0003', 't30-token-3', 2,
  date_trunc('week', current_date)::date, 0,
  (select jsonb_agg('[true,true,false,false,false,false,false]'::jsonb) from generate_series(1, 21))) \gset
reset role;
select pg_temp.sign_in(pg_temp.u(6));
set local role authenticated;
select owner_user_id as newest_owner from public.list_community_boards() \gset
reset role;
select pg_temp.assert(:'newest_owner' = pg_temp.u(3)::text, 'a snapshot did not move a public board to the top of Everyone');

-- The page query reads the partial index of public boards.
do $$
declare
  plan jsonb;
begin
  set local enable_seqscan = off;
  execute $q$
    explain (format json)
    select boards.id
    from public.boards boards
    where boards.visibility = 'public'
      and boards.archived_at is null
      and (boards.last_activity_at, boards.id) < ('infinity'::timestamptz, '00000000-0000-0000-0000-000000000000'::uuid)
    order by boards.last_activity_at desc, boards.id desc
    limit 30
  $q$ into plan;
  perform set_config('t30.plan', plan::text, true);
  reset enable_seqscan;
end;
$$;
select pg_temp.assert(current_setting('t30.plan') like '%boards_public_activity_idx%'
  and current_setting('t30.plan') not like '%"Sort"%',
  'the Everyone page query does not read boards_public_activity_idx in order: ' || current_setting('t30.plan'));
select pg_temp.assert(
  (select prosrc from pg_proc where oid = 'public.list_community_boards(timestamptz, uuid)'::regprocedure)
    like '%order by boards.last_activity_at desc, boards.id desc%',
  'list_community_boards does not page on boards.last_activity_at');

-- ---------------------------------------------------------------------------
-- Retention
-- ---------------------------------------------------------------------------

insert into public.community_actions (user_id, action, created_at) values (pg_temp.u(1), 'search', now() - interval '31 days');
select public.purge_aged_community_actions() >= 1 as purged \gset
select pg_temp.assert(
  (select count(*) from public.community_actions where created_at < now() - interval '30 days') = 0,
  'rate-limit rows older than 30 days were not purged'
);

rollback;
