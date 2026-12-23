-- "Report a problem": who may send, how much, and what is kept.
--
-- Fails if: someone signed out can send, anyone can read the table, unknown or
-- huge details are stored, one person can pass 10 a day, everyone together can
-- pass 100 a day, or an old report or a deleted person's report stays.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"anon"}' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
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

insert into auth.users (id, email)
select ('91000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'test-problem-' || n || '@example.invalid' from generate_series(1, 30) as n;

set local role anon;
select pg_temp.assert(pg_temp.fails($$select public.send_problem_report('hello')$$), 'signed out, a report was taken');
reset role;

select pg_temp.sign_in('91000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.assert(public.send_problem_report(E'  It broke \n', jsonb_build_object('app', '2.0.0', 'screen', repeat('x', 5000), 'email', 'a@b.c', 'boards', null)) ->> 'status' = 'ok', 'a normal report was refused');
select pg_temp.assert(pg_temp.fails($$select public.send_problem_report('   ')$$), 'an empty report was taken');
select pg_temp.assert(pg_temp.fails($$select public.send_problem_report(repeat('x', 2001))$$), 'a report that is too long was taken');
select pg_temp.assert(public.send_problem_report('odd details', '[1,2]') ->> 'status' = 'ok', 'details that are no object broke the report');
select pg_temp.assert(pg_temp.fails('select * from public.problem_reports'), 'a person can read the reports');
select pg_temp.assert(pg_temp.fails('select public.purge_old_problem_reports()'), 'a person can delete reports');
select public.send_problem_report('again') from generate_series(1, 8);
select pg_temp.assert(public.send_problem_report('the 11th') ->> 'status' = 'rate_limited', 'no daily limit for one person');
reset role;

select pg_temp.assert(
  (select message = 'It broke' and details ? 'app' and not details ? 'email' and not details ? 'boards' and length(details ->> 'screen') = 500 and notify_state = 'pending'
   from public.problem_reports where message like '%broke%'), 'the wrong things were stored');

do $$
begin
  for n in 2..10 loop
    perform pg_temp.sign_in(('91000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid);
    perform public.send_problem_report('many') from generate_series(1, 10);
  end loop;
end;
$$;
select pg_temp.sign_in('91000000-0000-4000-8000-000000000011');
select pg_temp.assert(public.send_problem_report('number 101') ->> 'status' = 'rate_limited', 'no daily limit for everyone together');

delete from auth.users where id = '91000000-0000-4000-8000-000000000002';
select pg_temp.assert(not exists (select 1 from public.problem_reports where user_id = '91000000-0000-4000-8000-000000000002'), 'reports outlive the account');
update public.problem_reports set created_at = now() - interval '181 days' where user_id = '91000000-0000-4000-8000-000000000003';
select pg_temp.assert(public.purge_old_problem_reports() = 10, 'old reports stay');

rollback;
