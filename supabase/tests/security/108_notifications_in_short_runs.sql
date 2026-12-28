-- One run of the notifications ends by itself (20261231100000).
--
-- Fails if: a run that has used up its time claims for somebody it didn't get
-- to, the next runs leave somebody out or tell somebody twice, or a run could
-- be set to last longer than a request may.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.fails(p_sql text)
returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when others then
  return true;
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

\set noon '2027-01-06 12:00+00'
insert into auth.users (id, email)
select ('10800000-0000-4000-8000-00000000000' || n)::uuid, 't108-' || n || '@example.invalid' from generate_series(1, 5) n;
select public.register_factory_device('AO_T108_0001', 't108-token') is not null as made \gset
select public.claim_device_for_user('10800000-0000-4000-8000-000000000005', 'AO_T108_0001') is not null as claimed \gset
delete from public.notification_phones;
insert into public.notification_phones (token, user_id, app)
select repeat(n::text, 64), ('10800000-0000-4000-8000-00000000000' || n)::uuid, 'studio.addone' from generate_series(1, 4) n;
-- Each of the four has a cheer that waits.
insert into public.cheers (from_user_id, to_user_id, for_day, created_at)
select '10800000-0000-4000-8000-000000000005', ('10800000-0000-4000-8000-00000000000' || n)::uuid, '2027-01-06', timestamptz :'noon' - interval '1 hour' from generate_series(1, 4) n;
update public.notification_settings set enabled = true, cheers = true, run_ms = 0;
select pg_temp.sign_in(null);

-- Out of time from the start: one person each run, somebody else each time.
create temp table told as
select run, public.claim_notifications(:'noon') as answer from generate_series(1, 60) run;
select pg_temp.assert(bool_and(jsonb_typeof(answer) = 'array' and jsonb_array_length(answer) <= 1), 'a run without time left did not stop after one person') from told;
select pg_temp.assert(sum(jsonb_array_length(answer)) = 4, 'the runs after it left somebody out or told somebody twice') from told;
select pg_temp.assert((select count(distinct user_id) = 4 and count(*) = 4 from public.notifications where kind = 'cheer' and user_id::text like '10800000%'), 'what is written down is something else');

-- With time enough one run does it all, and an empty answer is a list.
delete from public.notifications where user_id::text like '10800000%';
update public.cheers set told = false where to_user_id::text like '10800000%';
update public.notification_settings set run_ms = 4000;
select pg_temp.assert(jsonb_array_length(public.claim_notifications(:'noon')) = 4, 'one run with time enough');
select pg_temp.assert(public.claim_notifications(:'noon') = '[]'::jsonb, 'nothing due is not an empty list');
select pg_temp.assert(pg_temp.fails('update public.notification_settings set run_ms = 9000'), 'a run may last longer than a request');

rollback;
