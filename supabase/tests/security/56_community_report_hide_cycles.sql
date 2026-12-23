-- Community second review, original finding 4. The same reporters cannot
-- hide one person again and again: reporters who counted towards an
-- automatic hide that ended unconfirmed do not count against that person
-- again for report_reporter_cooldown (90 days), whatever reason they give
-- and whether or not support closed the reports. An expired hide lifts on
-- the next community read even without pg_cron.
--
-- Fails if: an expired hide is still in force after a community read (no
-- cron run); the same three reporters hide the person again with a new
-- reason, or after support closed the reports, inside the cooldown; three
-- other reporters cannot; the original three cannot after the cooldown; a
-- hide a moderator confirmed and later lifted cools its reporters down.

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

create function pg_temp.u(i int) returns uuid language sql as $$
  select ('56000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid
$$;

-- Reporters p_first..p_last report the victim (1) for p_reason; answers the
-- victim's status afterwards.
create function pg_temp.report_round(p_first int, p_last int, p_reason text)
returns text language plpgsql as $$
declare i int;
begin
  for i in p_first..p_last loop
    perform pg_temp.sign_in(pg_temp.u(i));
    execute 'set local role authenticated';
    perform public.report_user(pg_temp.u(1), p_reason, null);
    execute 'reset role';
  end loop;
  return (select community_status::text from public.profiles where user_id = pg_temp.u(1));
end;
$$;

-- An expired hide, and a community read by someone (no cron, no direct
-- call of lift_expired_community_hides).
create function pg_temp.expire_and_read() returns text language plpgsql as $$
begin
  update public.community_hides set expires_at = now() - interval '1 minute', hidden_at = hidden_at - interval '8 days'
  where user_id = pg_temp.u(1) and lifted_at is null;
  -- Reports so far are older than the lift that is about to happen.
  update public.user_reports set created_at = created_at - interval '1 day' where reported_user_id = pg_temp.u(1);
  update public.community_hide_reporters set hidden_at = hidden_at - interval '8 days' where user_id = pg_temp.u(1) and lifted_unconfirmed_at is null;
  perform pg_temp.sign_in(pg_temp.u(9));
  execute 'set local role authenticated';
  perform count(*) from public.search_community('t56');
  execute 'reset role';
  -- now() is fixed in this transaction: put the lift an hour back, so
  -- reports filed "now" are after it.
  update public.community_hides set lifted_at = lifted_at - interval '1 hour' where user_id = pg_temp.u(1) and lifted_at is not null;
  return (select community_status::text from public.profiles where user_id = pg_temp.u(1));
end;
$$;

insert into auth.users (id, email, aud, role, created_at)
select pg_temp.u(i), 't56-' || i || '@example.test', 'authenticated', 'authenticated', now() - interval '30 days'
from generate_series(1, 9) i;
do $$ declare i int; begin
  for i in 1..9 loop
    perform pg_temp.sign_in(pg_temp.u(i));
    execute 'set local role authenticated';
    perform public.join_community('t56user' || i, 'User ' || i, true);
    execute 'reset role';
  end loop;
end $$;

-- Round 1: reporters 2-4 hide the victim.
select pg_temp.report_round(2, 4, 'spam') as round1 \gset
select pg_temp.assert(:'round1' = 'hidden', 'setup: three reporters did not hide the victim: ' || :'round1');
select pg_temp.assert(
  (select count(*) from public.community_hide_reporters where user_id = pg_temp.u(1) and lifted_unconfirmed_at is null) = 3,
  'the reporters who counted were not recorded');

-- The hide expires; a read lifts it.
select pg_temp.expire_and_read() as after_expiry \gset
select pg_temp.assert(:'after_expiry' = 'active', 'an expired hide was not lifted by a community read (no pg_cron): ' || :'after_expiry');

-- Round 2: the same three, a new reason. Then support closes the reports
-- and they try again with a third reason.
select pg_temp.report_round(2, 4, 'harassment') as round2 \gset
select public.moderate_community_user(pg_temp.u(1), 'close_reports', 'no action') ->> 'status' as closed \gset
select pg_temp.report_round(2, 4, 'impersonation') as round3 \gset
select pg_temp.assert(:'round2' = 'active' and :'round3' = 'active',
  format('the same reporters hid the person again inside the cooldown: new reason=%s after close=%s', :'round2', :'round3'));

-- Three other reporters still can.
select pg_temp.report_round(5, 7, 'spam') as round4 \gset
select pg_temp.assert(:'round4' = 'hidden', 'three new reporters could not hide the person: ' || :'round4');

-- A moderator lifts that hide before confirming it: those three cool down
-- too.
select public.moderate_community_user(pg_temp.u(1), 'unhide', 'not a problem') ->> 'status' as unhidden \gset
select pg_temp.assert(
  (select count(*) from public.community_hide_reporters where user_id = pg_temp.u(1) and lifted_unconfirmed_at is not null) = 6,
  'an unconfirmed hide lifted by a moderator did not cool its reporters down');
update public.user_reports set created_at = created_at - interval '1 day' where reported_user_id = pg_temp.u(1);
update public.community_hides set lifted_at = lifted_at - interval '1 hour' where user_id = pg_temp.u(1);
select pg_temp.report_round(5, 7, 'violence') as round5 \gset
select pg_temp.assert(:'round5' = 'active', 'reporters of a lifted unconfirmed hide hid the person again: ' || :'round5');

-- After the cooldown, the first three count again.
update public.community_hide_reporters set lifted_unconfirmed_at = lifted_unconfirmed_at - interval '91 days'
where user_id = pg_temp.u(1) and reporter_user_id in (pg_temp.u(2), pg_temp.u(3), pg_temp.u(4));
select pg_temp.report_round(2, 4, 'other') as round6 \gset
select pg_temp.assert(:'round6' = 'hidden', 'reporters past the cooldown do not count again: ' || :'round6');

-- A confirmed hide, later lifted by a moderator, does not cool down its
-- reporters (they were right).
select public.moderate_community_user(pg_temp.u(1), 'hide', 'confirmed') ->> 'status' as confirmed \gset
select public.moderate_community_user(pg_temp.u(1), 'unhide', 'resolved') ->> 'status' as resolved \gset
select pg_temp.assert(
  (select count(*) from public.community_hide_reporters
   where user_id = pg_temp.u(1) and reporter_user_id in (pg_temp.u(2), pg_temp.u(3), pg_temp.u(4))
     and lifted_unconfirmed_at > now() - interval '1 day') = 0,
  'lifting a confirmed hide cooled its reporters down');

rollback;
