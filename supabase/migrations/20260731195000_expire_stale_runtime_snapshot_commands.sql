-- Runtime snapshot requests are observational and become useless quickly.
-- Unlike state-changing commands, they must not remain queued indefinitely
-- for devices that are offline or have moved to another environment.

create or replace function public.cancel_expired_runtime_snapshot_commands()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  cancelled_count integer;
begin
  update public.device_commands
  set
    status = 'cancelled',
    last_error = 'Runtime snapshot request expired after 10 minutes without acknowledgement.'
  where kind = 'request_runtime_snapshot'
    and status in ('queued', 'delivered')
    and requested_at <= now() - interval '10 minutes';

  get diagnostics cancelled_count = row_count;
  return cancelled_count;
end;
$$;

comment on function public.cancel_expired_runtime_snapshot_commands() is
  'Cron/operator-only lifecycle helper. Cancels observational runtime snapshot requests that remain queued or delivered for more than 10 minutes; durable state-changing commands are intentionally untouched.';

revoke all on function public.cancel_expired_runtime_snapshot_commands() from public;
revoke execute on function public.cancel_expired_runtime_snapshot_commands() from anon, authenticated;
grant execute on function public.cancel_expired_runtime_snapshot_commands() to service_role;

do $$
declare
  existing_job bigint;
begin
  select jobid
  into existing_job
  from cron.job
  where jobname = 'addone-cancel-expired-runtime-snapshot-commands';

  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;
end $$;

select cron.schedule(
  'addone-cancel-expired-runtime-snapshot-commands',
  '* * * * *',
  $$select public.cancel_expired_runtime_snapshot_commands()$$
);

