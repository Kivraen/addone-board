begin;

-- Two runs of the mail job at once mailed the same reports twice: a report is
-- marked only after its mail. Now one run holds the reports, for five minutes
-- at most, as ops_begin_run does for the status mails.
--
-- Way back: drop both functions. brevo-lifecycle-sync works without them.

create or replace function public.report_mails_begin()
returns boolean
language sql
security definer
set search_path = ''
as $$
  with begun as (
    insert into public.ops_state as state (key, value, updated_at) values ('report_mails', 'true'::jsonb, now())
    on conflict (key) do update set value = 'true'::jsonb, updated_at = now()
      where state.value = 'false'::jsonb or state.updated_at < now() - interval '5 minutes'
    returning 1
  )
  select exists (select 1 from begun);
$$;

create or replace function public.report_mails_end()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.ops_state set value = 'false'::jsonb, updated_at = now() where key = 'report_mails';
$$;

revoke all on function public.report_mails_begin(), public.report_mails_end() from public, anon, authenticated;
grant execute on function public.report_mails_begin(), public.report_mails_end() to service_role;

commit;
