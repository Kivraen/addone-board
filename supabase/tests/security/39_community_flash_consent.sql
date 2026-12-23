-- C1, security review findings 3 and 9 (flash settings). A stranger's board
-- cannot flash a follower's board without the follower's choice, cannot
-- cancel other boards' flashes, and learns nothing about how many followers
-- are online; flash-setting changes are rate-limited.
--
-- Fails if: a public follow flashes after the follower turned it off (a new
-- one starts on since 20261223110000); a flash from one source cancels a waiting flash from another source;
-- the flash answer carries a recipient count; set_follow_flash has no
-- limit.
-- Also checks the legitimate paths: after the follower turns flashes on the
-- flash arrives; a newer flash from the same source still supersedes its
-- older one; a share-code follow flashes as before.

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

-- Flash from source board p_uid; answers the RPC's answer.
create function pg_temp.flash(p_uid text, p_token text, p_key text)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  answer := public.queue_friend_celebration_from_device(p_uid, p_token, current_date,
    date_trunc('week', current_date)::date, 0, 5,
    (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    'classic', '{}'::jsonb, p_key);
  reset role;
  return answer;
end;
$$;

create function pg_temp.flashes(p_recipient text, p_source text, p_status text default null)
returns integer language sql as $$
  select count(*)::integer
  from public.device_commands commands
  join public.devices recipient on recipient.id = commands.device_id
  where recipient.hardware_uid = p_recipient
    and commands.kind = 'play_friend_celebration'
    -- A community recipient's payload has no source id: match its hashed key.
    and (commands.payload ->> 'source_device_id' = (select id::text from public.devices where hardware_uid = p_source)
      or commands.request_key like 'friend-celebration:c:' || encode(sha256(convert_to('addone.flash-pair:' || (select id::text from public.devices where hardware_uid = p_source) || ':' || commands.device_id::text, 'UTF8')), 'hex') || ':%')
    and (p_status is null or commands.status::text = p_status);
$$;

-- s, t: strangers with public boards; f: follower; l: share-code viewer
insert into auth.users (id, email, aud, role) values
  ('39000000-0000-4000-8000-00000000000a', 't39-s@example.test', 'authenticated', 'authenticated'),
  ('39000000-0000-4000-8000-00000000000b', 't39-t@example.test', 'authenticated', 'authenticated'),
  ('39000000-0000-4000-8000-00000000000c', 't39-f@example.test', 'authenticated', 'authenticated'),
  ('39000000-0000-4000-8000-00000000000d', 't39-l@example.test', 'authenticated', 'authenticated');

select id as s_device from public.register_factory_device('AO_T39_000S', 't39-s') \gset
select id as t_device from public.register_factory_device('AO_T39_000T', 't39-t') \gset
select id as f_device from public.register_factory_device('AO_T39_000F', 't39-f') \gset
select id as l_device from public.register_factory_device('AO_T39_000L', 't39-l') \gset
select public.claim_device_for_user('39000000-0000-4000-8000-00000000000a', 'AO_T39_000S') is not null as c1 \gset
select public.claim_device_for_user('39000000-0000-4000-8000-00000000000b', 'AO_T39_000T') is not null as c2 \gset
select public.claim_device_for_user('39000000-0000-4000-8000-00000000000c', 'AO_T39_000F') is not null as c3 \gset
select public.claim_device_for_user('39000000-0000-4000-8000-00000000000d', 'AO_T39_000L') is not null as c4 \gset
update public.devices set last_seen_at = now() where hardware_uid like 'AO_T39_%';

select pg_temp.sign_in('39000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.join_community('t39_s', 'S', true) ->> 'status' as js \gset
select public.set_board_visibility(:'s_device', 'public') ->> 'visibility' as vs \gset
reset role;
select pg_temp.sign_in('39000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.join_community('t39_t', 'T', true) ->> 'status' as jt \gset
select public.set_board_visibility(:'t_device', 'public') ->> 'visibility' as vt \gset
reset role;
select pg_temp.sign_in('39000000-0000-4000-8000-00000000000c');
set local role authenticated;
select public.join_community('t39_f', 'F', true) ->> 'status' as jf \gset
select public.follow_person('39000000-0000-4000-8000-00000000000a') ->> 'status' as f_follows_s \gset
select public.follow_person('39000000-0000-4000-8000-00000000000b') ->> 'status' as f_follows_t \gset
reset role;
select pg_temp.assert(:'f_follows_s' = 'following' and :'f_follows_t' = 'following', 'setup: public follows failed');

-- ---------------------------------------------------------------------------
-- On from the start, and off when the follower says so
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  (select bool_and(flash_enabled) from public.board_follows where follower_user_id = '39000000-0000-4000-8000-00000000000c'),
  'a new community follow starts with flashes off');
select pg_temp.sign_in('39000000-0000-4000-8000-00000000000c');
set local role authenticated;
select count(*) as turned_off from (
  select public.set_follow_flash(board_id, false) from public.list_following() where status = 'following'
) t \gset
reset role;
select pg_temp.assert(:turned_off = 2, 'setup: the follower could not turn flashes off');

select pg_temp.flash('AO_T39_000S', 't39-s', 'k1') as answer1 \gset
select pg_temp.assert(pg_temp.flashes('AO_T39_000F', 'AO_T39_000S') = 0, 'a public follow flashed after the follower turned it off');

-- The board calling with its own credential (the firmware's direct path)
-- gets no recipient count; the gateway (service role) still gets it.
select pg_temp.sign_in(null);
set local role anon;
select public.queue_friend_celebration_from_device('AO_T39_000S', 't39-s', current_date,
  date_trunc('week', current_date)::date, 0, 5,
  (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
  'classic', '{}'::jsonb, 'k1-board') as answer_board \gset
reset role;
select pg_temp.assert(not (:'answer_board'::jsonb ? 'queued_count') and (:'answer_board'::jsonb ? 'expires_at'),
  'the flash answer to the board carries a recipient count: ' || :'answer_board');
select pg_temp.assert(:'answer1'::jsonb ? 'queued_count', 'legitimate path broken: the gateway answer lost queued_count: ' || :'answer1');
select pg_temp.assert(
  (select bool_and(not flash_enabled) from public.board_follows where follower_user_id = '39000000-0000-4000-8000-00000000000c')
  and (select bool_and(not celebration_enabled) from public.device_memberships
       where user_id = '39000000-0000-4000-8000-00000000000c' and role = 'viewer'),
  'the follower''s choice did not reach the row the flash reads');

select pg_temp.sign_in('39000000-0000-4000-8000-00000000000c');
set local role authenticated;
select count(*) as turned_on from (
  select public.set_follow_flash(board_id, true) from public.list_following() where status = 'following'
) t \gset
reset role;
select pg_temp.assert(:turned_on = 2, 'setup: the follower could not turn flashes on');

-- ---------------------------------------------------------------------------
-- One source never cancels another
-- ---------------------------------------------------------------------------

select pg_temp.flash('AO_T39_000S', 't39-s', 'k2') is not null as fs1 \gset
select pg_temp.flash('AO_T39_000T', 't39-t', 'k3') is not null as ft1 \gset
select pg_temp.assert(pg_temp.flashes('AO_T39_000F', 'AO_T39_000S', 'queued') = 1,
  'a flash from one source cancelled a waiting flash from another source');
select pg_temp.assert(pg_temp.flashes('AO_T39_000F', 'AO_T39_000T', 'queued') = 1,
  'legitimate path broken: the follower who turned flashes on got none');
select pg_temp.flash('AO_T39_000S', 't39-s', 'k4') is not null as fs2 \gset
select pg_temp.assert(pg_temp.flashes('AO_T39_000F', 'AO_T39_000S', 'queued') = 1
  and pg_temp.flashes('AO_T39_000F', 'AO_T39_000S', 'cancelled') = 1
  and pg_temp.flashes('AO_T39_000F', 'AO_T39_000T', 'queued') = 1,
  'legitimate path broken: a newer flash did not supersede only the same source''s older one');

-- ---------------------------------------------------------------------------
-- A share-code follow flashes as before
-- ---------------------------------------------------------------------------

insert into public.device_share_codes (device_id, code) values (:'s_device', 'TTNINEAA')
on conflict (device_id) do update set code = excluded.code, is_active = true, expires_at = null;
select pg_temp.sign_in('39000000-0000-4000-8000-00000000000d');
set local role authenticated;
select id as l_request from public.request_device_view_access('TTNINEAA') \gset
reset role;
select pg_temp.sign_in('39000000-0000-4000-8000-00000000000a');
set local role authenticated;
select status as l_approved from public.approve_device_view_request(:'l_request') \gset
reset role;
select pg_temp.flash('AO_T39_000S', 't39-s', 'k5') is not null as fs3 \gset
select pg_temp.assert(:'l_approved' = 'approved' and pg_temp.flashes('AO_T39_000L', 'AO_T39_000S') = 1,
  'legitimate path broken: a share-code follow no longer flashes');

-- ---------------------------------------------------------------------------
-- Flash-setting changes are limited (finding 9)
-- ---------------------------------------------------------------------------

update public.community_settings set flash_setting_changes_per_hour = 5;
select board_id as s_board from public.devices where id = :'s_device' \gset
-- f already used 4 of 5.
select pg_temp.try_as('39000000-0000-4000-8000-00000000000c',
  format('select public.set_follow_flash(%L, false)', :'s_board')) as toggle3 \gset
select pg_temp.try_as('39000000-0000-4000-8000-00000000000c',
  format('select public.set_follow_flash(%L, true)', :'s_board')) as toggle4 \gset
select pg_temp.assert(:'toggle3' = 'ok' and :'toggle4' like '54000%', 'flash-setting changes are not limited: ' || :'toggle3' || ' / ' || :'toggle4');

rollback;
