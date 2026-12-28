-- Mails about reports: one run at a time (20261231130000).
--
-- Fails if: two runs hold them at once, a run that never ended holds them for
-- good, or a person can call it.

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

select pg_temp.assert(public.report_mails_begin(), 'the first run may not begin');
select pg_temp.assert(not public.report_mails_begin(), 'two runs at once');
select public.report_mails_end();
select pg_temp.assert(public.report_mails_begin(), 'after the end of a run the next may not begin');
update public.ops_state set updated_at = now() - interval '6 minutes' where key = 'report_mails';
select pg_temp.assert(public.report_mails_begin(), 'a run that never ended holds them for good');
-- The status mails have their own.
select pg_temp.assert(public.ops_begin_run(), 'the status mails wait for the reports');
select pg_temp.assert(
  not has_function_privilege(role, 'public.report_mails_begin()', 'execute') and not has_function_privilege(role, 'public.report_mails_end()', 'execute'),
  role || ' can hold the reports') from unnest(array['anon', 'authenticated']) role;

rollback;
