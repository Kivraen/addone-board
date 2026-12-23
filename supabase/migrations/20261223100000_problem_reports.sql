begin;

-- "Report a problem" in the app.
--
--   send_problem_report(message, details)
--     signed-in people only; 10 a day each and 100 a day in total, so nobody
--     can fill the database, the support mailbox or the daily mails of Brevo's
--     free plan (300, shared with the welcome mails). Of the details only the
--     five known keys are kept, each cut to 500 characters.
--   The hourly job (brevo-lifecycle-sync?action=email_reports) emails each new
--   report to support and marks it sent. It takes the least tried first and
--   gives up after 7 days, so a mail that is always refused blocks nothing.
--   purge_old_problem_reports()
--     deletes reports after 180 days, daily by pg_cron. Reports also go with
--     the account.

create table public.problem_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  message text not null check (char_length(message) between 1 and 2000),
  details jsonb not null default '{}'::jsonb,
  tries integer not null default 0,
  notify_state text not null default 'pending' check (notify_state in ('pending', 'sent')),
  created_at timestamptz not null default now()
);

comment on table public.problem_reports is 'What people send with "Report a problem". No client access; the service role reads and marks them.';

create index problem_reports_user_created_idx on public.problem_reports (user_id, created_at desc);
create index problem_reports_created_idx on public.problem_reports (created_at);

alter table public.problem_reports enable row level security;
revoke all on table public.problem_reports from public, anon, authenticated;
grant select, update on table public.problem_reports to service_role;

create function public.send_problem_report(p_message text, p_details jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  cleaned_message text := btrim(coalesce(p_message, ''), E' \t\r\n');
  cleaned_details jsonb;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;
  if char_length(cleaned_message) not between 1 and 2000 then
    raise exception 'Write between 1 and 2000 characters.';
  end if;

  select coalesce(jsonb_object_agg(entry.key, left(entry.value, 500)), '{}'::jsonb)
  into cleaned_details
  from jsonb_each_text(case when jsonb_typeof(p_details) = 'object' then p_details else '{}'::jsonb end) as entry
  where entry.key in ('app', 'device', 'screen', 'last_error', 'boards')
    and entry.value is not null;

  -- One at a time, so that two calls at once can't both be the last one allowed.
  perform pg_advisory_xact_lock(hashtextextended('addone.problem-report', 0));
  if (select count(*) from public.problem_reports where user_id = me and created_at > now() - interval '1 day') >= 10
     or (select count(*) from public.problem_reports where created_at > now() - interval '1 day') >= 100 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  insert into public.problem_reports (user_id, message, details) values (me, cleaned_message, cleaned_details);
  return jsonb_build_object('status', 'ok');
end;
$$;

revoke all on function public.send_problem_report(text, jsonb) from public, anon;
grant execute on function public.send_problem_report(text, jsonb) to authenticated;

create function public.purge_old_problem_reports()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  delete from public.problem_reports where created_at < now() - interval '180 days';
  get diagnostics removed = row_count;
  return removed;
end;
$$;

revoke all on function public.purge_old_problem_reports() from public, anon, authenticated;
grant execute on function public.purge_old_problem_reports() to service_role;

do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed; addone-purge-problem-reports was not scheduled.';
    return;
  end if;
  perform cron.schedule('addone-purge-problem-reports', '40 2 * * *', 'select public.purge_old_problem_reports()');
end;
$$;

commit;
