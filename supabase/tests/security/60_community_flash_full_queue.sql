-- Community second review (flash). On the board-credential path (the board
-- calls with its own token, role anon), one recipient board whose command
-- queue is full must not fail the call for the others: that recipient is
-- skipped (its earlier flash from this source is not cancelled either) and
-- every other recipient still gets the flash.
--
-- Fails if: the call raises because one recipient's queue is full; another
-- recipient gets no flash; the full recipient's earlier flash from this
-- source was cancelled.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.u(p_n integer)
returns uuid language sql immutable as $$
  select ('60000000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
$$;

-- The board's own call (anon, as the firmware's HTTPS path).
create function pg_temp.flash(p_key text)
returns text language plpgsql as $$
declare
  answer jsonb;
begin
  perform set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'anon', true),
    set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  begin
    answer := public.queue_friend_celebration_from_device('AO_T60_SRC', 't60-src', current_date,
      date_trunc('week', current_date)::date, 0, 5,
      (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
      'classic', '{}'::jsonb, p_key);
  exception when others then
    reset role;
    return 'error ' || sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return answer::text;
end;
$$;

create function pg_temp.got(p_n integer, p_status text default null)
returns integer language sql as $$
  select count(*)::integer
  from public.device_commands commands
  join public.devices devices on devices.id = commands.device_id
  where devices.hardware_uid = 'AO_T60_F' || p_n
    and commands.kind = 'play_friend_celebration'
    and (p_status is null or commands.status::text = p_status);
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(n), 't60-' || n || '@example.test', 'authenticated', 'authenticated'
from generate_series(1, 4) n;

select id as src_device from public.register_factory_device('AO_T60_SRC', 't60-src') \gset
select public.claim_device_for_user(pg_temp.u(1), 'AO_T60_SRC') is not null as c0 \gset
select board_id as src_board from public.devices where id = :'src_device' \gset
do $$
declare n integer;
begin
  for n in 1..3 loop
    perform public.register_factory_device('AO_T60_F' || n, 't60-f' || n);
    perform public.claim_device_for_user(pg_temp.u(n + 1), 'AO_T60_F' || n);
  end loop;
end $$;

insert into public.board_follows (follower_user_id, board_id, flash_enabled)
select pg_temp.u(n), :'src_board', true from generate_series(2, 4) n;
update public.devices set last_seen_at = now() where hardware_uid like 'AO_T60_%';

-- A first flash reaches all three.
select pg_temp.flash('t60-first') as first_answer \gset
select pg_temp.assert(:'first_answer' not like 'error%' and pg_temp.got(1) = 1 and pg_temp.got(2) = 1 and pg_temp.got(3) = 1,
  'setup: the first flash did not reach every follower: ' || :'first_answer');

-- F2's queue fills up (32 waiting commands in the last 24 hours), written
-- here as the database owner, not as a client.
select set_config('request.jwt.claims', '', true) is not null as c1, set_config('request.jwt.claim.role', '', true) is not null as c2 \gset
insert into public.device_commands (device_id, kind, payload, status, requested_at)
select devices.id, 'sync_settings', '{}'::jsonb, 'queued', now() - interval '1 minute'
from public.devices devices, generate_series(1, 32)
where devices.hardware_uid = 'AO_T60_F2';

select pg_temp.flash('t60-second') as second_answer \gset
select pg_temp.assert(:'second_answer' not like 'error%' and (:'second_answer')::jsonb ? 'expires_at',
  'one recipient''s full queue failed the whole call: ' || :'second_answer');
select pg_temp.assert(pg_temp.got(1) = 2 and pg_temp.got(3) = 2,
  format('the other recipients did not get the second flash: F1=%s F3=%s', pg_temp.got(1), pg_temp.got(3)));
select pg_temp.assert(pg_temp.got(2) = 1 and pg_temp.got(2, 'queued') = 1,
  format('the full recipient got a flash, or lost its earlier one: total=%s queued=%s', pg_temp.got(2), pg_temp.got(2, 'queued')));

rollback;
