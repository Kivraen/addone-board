-- C1, security review finding 4. Reports cannot hide someone for good.
--
-- Only joined, active reporters whose account is at least 7 days old and who
-- are not blocked by the person count towards the automatic hide; the hide
-- lasts 90 days pending review, queues a support alert, and lifts by itself
-- unless a moderator confirmed it; leaving and joining again does not clear
-- a confirmed hide.
--
-- Fails if: three new accounts, three accounts that never joined, three
-- suspended or hidden people, or three people the target blocked can hide
-- someone; a hide has no end or no support alert; an unconfirmed hide does
-- not lift after its review time, or a confirmed one does; the reports from
-- before a lifted hide count again at once; leave and rejoin clears a
-- confirmed hide.
-- Also checks the legitimate path: three eligible reporters do hide.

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

create function pg_temp.u(p_n integer)
returns uuid language sql immutable as $$
  select ('36000000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
$$;

create function pg_temp.status(p_n integer)
returns text language sql as $$
  select community_status::text from public.profiles where user_id = pg_temp.u(p_n);
$$;

-- Reports p_target by every person in p_reporters, for 'spam'.
create function pg_temp.report_by(p_reporters integer[], p_target integer)
returns void language plpgsql as $$
declare
  n integer;
begin
  foreach n in array p_reporters loop
    perform pg_temp.sign_in(pg_temp.u(n));
    set local role authenticated;
    perform public.report_user(pg_temp.u(p_target), 'spam');
    reset role;
  end loop;
end;
$$;

-- 1: target; 2: second target; 10-12 new accounts; 20-22 old, never joined;
-- 30-32 old, joined, then blocked by the target; 40-41 old, joined,
-- suspended / hidden; 50-55 old, joined, active (eligible).
insert into auth.users (id, email, aud, role, created_at)
select pg_temp.u(n), 't36-' || n || '@example.test', 'authenticated', 'authenticated',
  case when n between 10 and 12 then now() - interval '2 days' else now() - interval '60 days' end
from unnest(array[1, 2, 10, 11, 12, 20, 21, 22, 30, 31, 32, 40, 41, 50, 51, 52, 53, 54, 55]) n;

do $$
declare
  n integer;
begin
  foreach n in array array[1, 2, 10, 11, 12, 30, 31, 32, 40, 41, 50, 51, 52, 53, 54, 55] loop
    perform pg_temp.sign_in(pg_temp.u(n));
    set local role authenticated;
    perform public.join_community('t36_p' || n, 'Person ' || n, true);
    reset role;
  end loop;
end;
$$;

update public.profiles set community_status = 'suspended' where user_id = pg_temp.u(40);
update public.profiles set community_status = 'hidden' where user_id = pg_temp.u(41);

select pg_temp.sign_in(pg_temp.u(1));
set local role authenticated;
select public.block_user(pg_temp.u(30)) ->> 'status' as b1 \gset
select public.block_user(pg_temp.u(31)) ->> 'status' as b2 \gset
select public.block_user(pg_temp.u(32)) ->> 'status' as b3 \gset
reset role;

-- ---------------------------------------------------------------------------
-- Reporters who do not count
-- ---------------------------------------------------------------------------

select pg_temp.report_by(array[10, 11, 12], 1);
select pg_temp.assert(pg_temp.status(1) = 'active', 'three accounts younger than 7 days hid a person');
select pg_temp.report_by(array[20, 21, 22], 1);
select pg_temp.assert(pg_temp.status(1) = 'active', 'three accounts that never joined hid a person');
select pg_temp.report_by(array[30, 31, 32], 1);
select pg_temp.assert(pg_temp.status(1) = 'active', 'three people the target blocked hid the target');
select pg_temp.report_by(array[40, 41], 1);
select pg_temp.assert(pg_temp.status(1) = 'active', 'suspended or hidden reporters counted towards a hide');
select pg_temp.report_by(array[50, 51], 1);
select pg_temp.assert(pg_temp.status(1) = 'active', 'two eligible reporters plus ineligible ones hid a person');
select pg_temp.assert(
  (select count(*) from public.user_reports where reported_user_id = pg_temp.u(1)) = 13,
  'setup: every report should still be stored for support'
);

-- ---------------------------------------------------------------------------
-- The third eligible reporter: a hide pending review
-- ---------------------------------------------------------------------------

select pg_temp.report_by(array[52], 1);
select pg_temp.assert(pg_temp.status(1) = 'hidden', 'legitimate path broken: three eligible reporters did not hide the person');
select pg_temp.assert(
  (select source = 'auto' and lifted_at is null
          and expires_at between now() + interval '89 days 23 hours' and now() + interval '90 days 1 hour'
   from public.community_hides where user_id = pg_temp.u(1)),
  'the automatic hide does not wait 90 days for a review'
);
select pg_temp.assert(
  (select count(*) from public.community_support_alerts where user_id = pg_temp.u(1) and kind = 'auto_hide' and notify_state = 'pending') = 1,
  'the automatic hide queued no support alert'
);

-- Unconfirmed: it lifts after its review time. (now() is fixed inside this
-- transaction, so time is moved by hand: the reports so far are an hour old
-- and the lift happened half an hour ago.)
select public.lift_expired_community_hides() as lifted_early \gset
select pg_temp.assert(:lifted_early = 0 and pg_temp.status(1) = 'hidden', 'an automatic hide lifted before its review time');
update public.user_reports set created_at = created_at - interval '1 hour' where reported_user_id = pg_temp.u(1);
update public.community_hides set expires_at = now() - interval '1 minute' where user_id = pg_temp.u(1);
select public.lift_expired_community_hides() as lifted \gset
select pg_temp.assert(:lifted = 1 and pg_temp.status(1) = 'active', 'an unconfirmed automatic hide did not lift after its review time');
update public.community_hides set lifted_at = now() - interval '30 minutes' where user_id = pg_temp.u(1);

-- The old reports do not hide again at once; three new eligible ones do.
select pg_temp.report_by(array[53], 1);
select pg_temp.assert(pg_temp.status(1) = 'active', 'reports from before a lifted hide counted again');
select pg_temp.report_by(array[54, 55], 1);
select pg_temp.assert(pg_temp.status(1) = 'hidden', 'legitimate path broken: three new eligible reports after a lift did not hide');

-- Confirmed by a moderator: it no longer lifts.
select public.moderate_community_user(pg_temp.u(1), 'hide', 'confirmed') ->> 'status' as confirmed \gset
update public.community_hides set expires_at = now() - interval '1 minute' where user_id = pg_temp.u(1) and expires_at is not null;
select public.lift_expired_community_hides() as lifted_confirmed \gset
select pg_temp.assert(:'confirmed' = 'ok' and :lifted_confirmed = 0 and pg_temp.status(1) = 'hidden',
  'a moderator-confirmed hide lifted by itself');

-- Leaving and joining again does not clear it.
select pg_temp.sign_in(pg_temp.u(1));
set local role authenticated;
select public.leave_community() ->> 'status' as left_status \gset
select public.join_community('t36_p1', 'Person 1', true) ->> 'status' as rejoined \gset
reset role;
select pg_temp.assert(:'left_status' = 'ok' and :'rejoined' = 'ok' and pg_temp.status(1) = 'hidden',
  'leaving and joining again cleared a confirmed hide: ' || :'rejoined' || ' ' || pg_temp.status(1));

-- A hide made by a moderator alone never lifts by itself either.
select public.moderate_community_user(pg_temp.u(2), 'hide', null) ->> 'status' as mod_hide \gset
select public.lift_expired_community_hides() as lifted_mod \gset
select pg_temp.assert(pg_temp.status(2) = 'hidden' and :lifted_mod = 0, 'a moderator hide lifted by itself');

-- Unhide by the moderator ends it.
select public.moderate_community_user(pg_temp.u(1), 'unhide', 'reviewed') ->> 'status' as unhidden \gset
select pg_temp.assert(pg_temp.status(1) = 'active'
  and (select lifted_at is not null from public.community_hides where user_id = pg_temp.u(1)),
  'legitimate path broken: unhide did not end the hide');

rollback;
