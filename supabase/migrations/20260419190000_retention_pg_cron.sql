-- Retention via pg_cron (Theme 8.3, B9 / CA-003).
-- Without retention, every snapshot accumulates indefinitely (~150 GB/year
-- at 10k devices). Cheap to ship now; expensive to retrofit on a populated
-- table under load. Per AddOne_V1_Canonical_Spec.md:
--   - device_runtime_snapshots: keep 30 days
--   - device_commands:          keep 7 days

create extension if not exists pg_cron with schema extensions;

create or replace function public.purge_aged_runtime_snapshots()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.device_runtime_snapshots
  where created_at < now() - interval '30 days';
end;
$$;

create or replace function public.purge_aged_device_commands()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- requested_at is the canonical "created" timestamp on this table.
  delete from public.device_commands
  where requested_at < now() - interval '7 days';
end;
$$;

comment on function public.purge_aged_runtime_snapshots is
  'Theme 8.3 retention. Runs daily via pg_cron; deletes runtime snapshots older than 30 days.';
comment on function public.purge_aged_device_commands is
  'Theme 8.3 retention. Runs daily via pg_cron; deletes device commands older than 7 days.';

-- Idempotent schedule: unschedule any existing jobs of the same name first.
do $$
declare
  existing_job bigint;
begin
  select jobid into existing_job from cron.job where jobname = 'addone-purge-runtime-snapshots';
  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;

  select jobid into existing_job from cron.job where jobname = 'addone-purge-device-commands';
  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;
end $$;

-- Daily at 02:00 UTC (low-traffic window).
select cron.schedule(
  'addone-purge-runtime-snapshots',
  '0 2 * * *',
  $$select public.purge_aged_runtime_snapshots()$$
);

select cron.schedule(
  'addone-purge-device-commands',
  '15 2 * * *',
  $$select public.purge_aged_device_commands()$$
);
