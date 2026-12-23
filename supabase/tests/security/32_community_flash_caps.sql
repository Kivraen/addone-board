-- C1. Flash caps (queue_friend_celebration_from_device, same signature).
--
-- Fails if: one completion reaches more recipient boards than
-- community_settings.flash_max_recipients_per_completion, or skips a mutual
-- follow for a one-way one; a recipient board gets more flashes in 24 hours
-- (from all sources) than flash_max_per_recipient_per_day; a board whose
-- owner switched flash_for_following off still flashes; quiet hours, when
-- enforced, let a flash through. The limits are lowered for the test.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.as_service()
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claims', '{"role":"service_role"}', true);
$$;

create function pg_temp.u(p_n integer)
returns uuid language sql immutable as $$
  select ('32000000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
$$;

-- Flashes this call queued (the answer no longer carries a count).
create function pg_temp.flash(p_key text)
returns integer language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.as_service();
  set local role service_role;
  answer := public.queue_friend_celebration_from_device('AO_T32_SRC', 't32-src', current_date,
    date_trunc('week', current_date)::date, 0, 5,
    (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    'classic', '{}'::jsonb, p_key);
  reset role;
  return (
    select count(*)::integer from public.device_commands
    where kind = 'play_friend_celebration'
      -- This call's flashes: a share-code recipient's payload names the
      -- event; a community recipient's request key ends in its hash.
      and (
        (payload ->> 'emitted_at' = p_key
         and payload ->> 'source_device_id' = (select id::text from public.devices where hardware_uid = 'AO_T32_SRC'))
        or request_key like '%:' || encode(sha256(convert_to('addone.flash-event:'
          || (select id::text from public.devices where hardware_uid = 'AO_T32_SRC') || ':' || current_date::text || ':' || p_key, 'UTF8')), 'hex')
      )
  );
end;
$$;

-- Flashes queued for follower n's board by the source in this test.
create function pg_temp.got(p_n integer)
returns integer language sql as $$
  select count(*)::integer
  from public.device_commands commands
  join public.devices devices on devices.id = commands.device_id
  where devices.hardware_uid = 'AO_T32_F' || p_n
    and commands.kind = 'play_friend_celebration'
    and (commands.payload ->> 'source_device_id' = (select id::text from public.devices where hardware_uid = 'AO_T32_SRC')
      or commands.request_key like 'friend-celebration:c:' || encode(sha256(convert_to('addone.flash-pair:' || (select id::text from public.devices where hardware_uid = 'AO_T32_SRC') || ':' || commands.device_id::text, 'UTF8')), 'hex') || ':%');
$$;

-- 1: source owner; 2..6: followers F1..F5, each with an online board.
insert into auth.users (id, email, aud, role)
select pg_temp.u(n), 't32-' || n || '@example.test', 'authenticated', 'authenticated'
from generate_series(1, 6) n;

select id as src_device from public.register_factory_device('AO_T32_SRC', 't32-src') \gset
select public.claim_device_for_user(pg_temp.u(1), 'AO_T32_SRC') is not null as c0 \gset
select board_id as src_board from public.devices where id = :'src_device' \gset

do $$
declare
  n integer;
begin
  for n in 1..5 loop
    perform public.register_factory_device('AO_T32_F' || n, 't32-f' || n);
    perform public.claim_device_for_user(pg_temp.u(n + 1), 'AO_T32_F' || n);
  end loop;
end;
$$;

-- Each follower follows the source board with flashes on; the source owner
-- follows F3 back.
insert into public.board_follows (follower_user_id, board_id, flash_enabled)
select pg_temp.u(n), :'src_board', true from generate_series(2, 6) n;
insert into public.board_follows (follower_user_id, board_id)
select pg_temp.u(1), board_id from public.devices where hardware_uid = 'AO_T32_F3';

-- Follow order: F1 oldest ... F3 newest.
update public.device_memberships m
set approved_at = now() - (case d.hardware_uid when 'AO_T32_F1' then 5 when 'AO_T32_F2' then 4 when 'AO_T32_F4' then 3 when 'AO_T32_F5' then 2 else 1 end) * interval '1 day'
from public.devices d, public.device_memberships owner_row
where m.device_id = :'src_device' and m.role = 'viewer'
  and owner_row.user_id = m.user_id and owner_row.role = 'owner' and owner_row.device_id = d.id;

update public.devices set last_seen_at = now() where hardware_uid like 'AO_T32_%';

-- ---------------------------------------------------------------------------
-- At most N recipients, mutual first
-- ---------------------------------------------------------------------------

update public.community_settings set flash_max_recipients_per_completion = 2;
select pg_temp.flash('t32-a') as queued_a \gset
select pg_temp.assert(:queued_a = 2, 'a completion reached more recipients than the cap: ' || :queued_a);
select pg_temp.assert(pg_temp.got(3) = 1, 'the mutual follow was not served first');
select pg_temp.assert(pg_temp.got(1) = 1, 'after mutual follows, the oldest follow was not next');

-- ---------------------------------------------------------------------------
-- Per recipient per day (all sources), and the recipient's own switch
-- ---------------------------------------------------------------------------

update public.community_settings set flash_max_recipients_per_completion = 100, flash_max_per_recipient_per_day = 1;
update public.devices set flash_for_following = false where hardware_uid = 'AO_T32_F2';
select pg_temp.flash('t32-b') as queued_b \gset
select pg_temp.assert(:queued_b = 2 and pg_temp.got(4) = 1 and pg_temp.got(5) = 1,
  'per-recipient daily cap or flash_for_following not applied: queued ' || :queued_b);
select pg_temp.assert(pg_temp.got(1) = 1 and pg_temp.got(3) = 1, 'a recipient board got more flashes than its daily cap');
select pg_temp.assert(pg_temp.got(2) = 0, 'a board whose owner switched flashes off got one');

-- The daily cap counts every source: a flash from another board fills it.
update public.community_settings set flash_max_per_recipient_per_day = 2;
update public.devices set flash_for_following = true where hardware_uid = 'AO_T32_F2';
insert into public.device_commands (device_id, kind, payload, status, request_key)
select id, 'play_friend_celebration', jsonb_build_object('source_device_id', gen_random_uuid()), 'applied', 'friend-celebration:other-source-1'
from public.devices where hardware_uid = 'AO_T32_F2';
insert into public.device_commands (device_id, kind, payload, status, request_key)
select id, 'play_friend_celebration', jsonb_build_object('source_device_id', gen_random_uuid()), 'applied', 'friend-celebration:other-source-2'
from public.devices where hardware_uid = 'AO_T32_F2';
select pg_temp.flash('t32-c') as queued_c \gset
select pg_temp.assert(pg_temp.got(2) = 0, 'flashes from other sources did not count towards the daily cap');

-- ---------------------------------------------------------------------------
-- Quiet hours, when enforced
-- ---------------------------------------------------------------------------

update public.community_settings set
  flash_max_per_recipient_per_day = 100,
  flash_quiet_hours_enforced = true,
  flash_quiet_start = '00:00',
  flash_quiet_end = '23:59:59.999999';
select pg_temp.flash('t32-d') as queued_quiet \gset
select pg_temp.assert(:queued_quiet = 0, 'a flash went through during enforced quiet hours: ' || :queued_quiet);

update public.devices set flash_quiet_hours = false where hardware_uid = 'AO_T32_F5';
select pg_temp.flash('t32-e') as queued_opted_out \gset
select pg_temp.assert(:queued_opted_out = 1, 'legitimate path broken: a board with quiet hours off got no flash: ' || :queued_opted_out);

-- Off (the C1 default): no effect.
update public.community_settings set flash_quiet_hours_enforced = false;
select pg_temp.assert(
  (select not flash_quiet_hours_enforced from public.community_settings),
  'setup'
);

rollback;
