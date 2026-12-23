-- Community third review (flash). A repeated event (MQTT at-least-once
-- delivery, a retry) changes nothing; a community recipient's board gets no
-- source device id or board time; a share-code recipient's payload and
-- request key are exactly as before.
--
-- Fails if: a second call with the same event cancels the queued flash,
-- inserts one, or reports queued_count > 0; queued_count is not the number
-- of rows inserted; a community recipient's payload carries
-- source_device_id or emitted_at, or its request key shows the source
-- device id or the emitted_at text; a share-code recipient's payload or
-- request key differs from the pre-change shape (old firmware); the
-- same-source cancel or the 5-per-source cap stops working for a community
-- recipient; a delivered flash is cancelled.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

-- The gateway's call (service role: the answer has queued_count).
create function pg_temp.flash(p_key text)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  answer := public.queue_friend_celebration_from_device('AO_T63_SRC', 't63-src', current_date,
    date_trunc('week', current_date)::date, 0, 5,
    (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    'classic', '{}'::jsonb, p_key);
  reset role;
  return answer;
end;
$$;

create function pg_temp.flashes(p_recipient text, p_status text default null)
returns integer language sql as $$
  select count(*)::integer
  from public.device_commands commands
  join public.devices recipient on recipient.id = commands.device_id
  where recipient.hardware_uid = p_recipient
    and commands.kind = 'play_friend_celebration'
    and (p_status is null or commands.status::text = p_status);
$$;

-- a: source owner; c: community follower; l: share-code follower.
insert into auth.users (id, email, aud, role) values
  ('63000000-0000-4000-8000-00000000000a', 't63-a@example.test', 'authenticated', 'authenticated'),
  ('63000000-0000-4000-8000-00000000000c', 't63-c@example.test', 'authenticated', 'authenticated'),
  ('63000000-0000-4000-8000-00000000000d', 't63-l@example.test', 'authenticated', 'authenticated');

select id as src from public.register_factory_device('AO_T63_SRC', 't63-src') \gset
select id as c_device from public.register_factory_device('AO_T63_C', 't63-c') \gset
select id as l_device from public.register_factory_device('AO_T63_L', 't63-l') \gset
select public.claim_device_for_user('63000000-0000-4000-8000-00000000000a', 'AO_T63_SRC') is not null as c1 \gset
select public.claim_device_for_user('63000000-0000-4000-8000-00000000000c', 'AO_T63_C') is not null as c2 \gset
select public.claim_device_for_user('63000000-0000-4000-8000-00000000000d', 'AO_T63_L') is not null as c3 \gset
select board_id as src_board from public.devices where id = :'src' \gset

insert into public.board_follows (follower_user_id, board_id, source, flash_enabled) values
  ('63000000-0000-4000-8000-00000000000c', :'src_board', 'community', true),
  ('63000000-0000-4000-8000-00000000000d', :'src_board', 'legacy', true);
update public.devices set last_seen_at = now() where hardware_uid like 'AO_T63_%';
select pg_temp.assert(
  (select string_agg(via_community::text, ',' order by via_community) from public.device_memberships
   where device_id = :'src' and role = 'viewer' and status = 'approved' and celebration_enabled) = 'false,true',
  'setup: one community and one share-code flashing viewer expected');

select habit_started_on_local as src_start from public.board_habit_eras where board_id = :'src_board' and history_era = 1 \gset

-- ---------------------------------------------------------------------------
-- First event: both get it; payloads and keys
-- ---------------------------------------------------------------------------

select pg_temp.flash('2026-12-14T09:41:27.123Z') as a1 \gset
select pg_temp.assert((:'a1')::jsonb ->> 'queued_count' = '2', 'first event: queued_count is not 2: ' || :'a1');

-- The share-code recipient: the payload and request key built exactly as
-- before this change.
select payload as l_payload, request_key as l_key from public.device_commands where device_id = :'l_device' \gset
select pg_temp.assert(
  (:'l_payload')::jsonb = jsonb_strip_nulls(jsonb_build_object(
    'source_device_id', (:'src')::uuid,
    'source_local_date', current_date::text,
    'expires_at', (:'a1')::jsonb ->> 'expires_at',
    'current_week_start', date_trunc('week', current_date)::date::text,
    'today_row', 0,
    'weekly_target', 5,
    'week_targets', null::jsonb,
    'habit_started_on_local', (:'src_start')::date,
    'board_days', (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    'palette_preset', 'classic',
    'palette_custom', '{}'::jsonb,
    'emitted_at', '2026-12-14T09:41:27.123Z',
    'transition_style', 'column_wipe',
    'transition_speed', 'balanced',
    'dwell_seconds', 15
  ))
  and :'l_key' = format('friend-celebration:%s:%s:%s:%s', :'l_device', :'src', current_date::text, '2026-12-14T09:41:27.123Z'),
  'the share-code recipient''s payload or request key changed: ' || :'l_payload' || ' / ' || :'l_key');

-- The community recipient: the same less the source id and board time;
-- the key shows neither.
select payload as c_payload, request_key as c_key from public.device_commands where device_id = :'c_device' \gset
select pg_temp.assert(
  (:'c_payload')::jsonb = (:'l_payload')::jsonb - 'source_device_id' - 'emitted_at',
  'the community recipient''s payload is not the share-code one less source_device_id and emitted_at: ' || :'c_payload');
select pg_temp.assert(
  position((:'src')::text in :'c_key') = 0 and position('09:41' in :'c_key') = 0 and position('2026-12-14' in :'c_key') = 0
  and :'c_key' ~ '^friend-celebration:c:[0-9a-f]{64}:[0-9a-f]{64}$',
  'the community recipient''s request key reveals the source or the time: ' || :'c_key');

-- ---------------------------------------------------------------------------
-- The same event again: nothing changes
-- ---------------------------------------------------------------------------

select pg_temp.flash('2026-12-14T09:41:27.123Z') as a2 \gset
select pg_temp.assert(
  (:'a2')::jsonb ->> 'queued_count' = '0'
  and pg_temp.flashes('AO_T63_C', 'queued') = 1 and pg_temp.flashes('AO_T63_C') = 1
  and pg_temp.flashes('AO_T63_L', 'queued') = 1 and pg_temp.flashes('AO_T63_L') = 1,
  format('a repeated event changed the flashes: answer %s, community %s/%s, share-code %s/%s', :'a2',
    pg_temp.flashes('AO_T63_C', 'queued'), pg_temp.flashes('AO_T63_C'), pg_temp.flashes('AO_T63_L', 'queued'), pg_temp.flashes('AO_T63_L')));

-- ---------------------------------------------------------------------------
-- A new event supersedes the queued one (community too); a delivered one
-- stays
-- ---------------------------------------------------------------------------

select pg_temp.flash('2026-12-14T09:45:00.000Z') as a3 \gset
select pg_temp.assert(
  (:'a3')::jsonb ->> 'queued_count' = '2'
  and pg_temp.flashes('AO_T63_C', 'queued') = 1 and pg_temp.flashes('AO_T63_C', 'cancelled') = 1
  and pg_temp.flashes('AO_T63_L', 'queued') = 1 and pg_temp.flashes('AO_T63_L', 'cancelled') = 1,
  'a new event did not supersede the queued flash from the same source: ' || :'a3');

update public.device_commands set status = 'delivered'
where device_id in (:'c_device', :'l_device') and status = 'queued';
select pg_temp.flash('2026-12-14T09:46:00.000Z') as a4 \gset
select pg_temp.assert(
  pg_temp.flashes('AO_T63_C', 'delivered') = 1 and pg_temp.flashes('AO_T63_L', 'delivered') = 1
  and pg_temp.flashes('AO_T63_C', 'queued') = 1 and pg_temp.flashes('AO_T63_L', 'queued') = 1,
  'a new event cancelled a delivered flash');

-- ---------------------------------------------------------------------------
-- 5 per source per recipient, counted for the community recipient too
-- ---------------------------------------------------------------------------

select pg_temp.flash('2026-12-14T09:47:00.000Z') as a5 \gset
select pg_temp.flash('2026-12-14T09:48:00.000Z') as a6 \gset
select pg_temp.assert(pg_temp.flashes('AO_T63_C') = 5 and pg_temp.flashes('AO_T63_L') = 5,
  format('setup: 5 flashes each expected: %s / %s', pg_temp.flashes('AO_T63_C'), pg_temp.flashes('AO_T63_L')));
select pg_temp.flash('2026-12-14T09:49:00.000Z') as a7 \gset
select pg_temp.assert(
  (:'a7')::jsonb ->> 'queued_count' = '0' and pg_temp.flashes('AO_T63_C') = 5 and pg_temp.flashes('AO_T63_L') = 5,
  'a sixth flash from one source reached a recipient in 24 hours: ' || :'a7');

rollback;
