-- Auto-process account-deletion requests after a 7-day cool-off window.
--
-- Replaces the fully-manual post-launch process. With 2 users in v1 beta,
-- manual was fine. Once real customers can request deletion, the flow
-- should not depend on a human processing the queue — both because the
-- SLA guarantee ("request recorded" → actual erase) would otherwise
-- depend on support being awake, and because Apple §5.1.1(v) reviewers
-- probe the "what actually happens when I tap the button" path.
--
-- This function:
--   1. Finds pending requests older than 7 days (the published cancel window).
--   2. Flips them to status='completed' FIRST so a retry can't double-process.
--   3. Deletes auth.users → cascades through every public.* table via
--      the ON DELETE CASCADE FKs that already exist.
--
-- Runs daily at 02:30 UTC (15 min after the device_commands purge so
-- they don't compete for vacuum/autovacuum).

create or replace function public.process_pending_account_deletions()
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  processed_count integer := 0;
  target_record record;
begin
  for target_record in
    select id, user_id
    from public.account_deletion_requests
    where status in ('pending', 'in_review')
      and last_requested_at < now() - interval '7 days'
    for update skip locked
  loop
    -- Mark completed FIRST so a crash mid-delete doesn't leave a row
    -- that re-processes on the next cron tick.
    update public.account_deletion_requests
    set status = 'completed',
        resolved_at = now(),
        updated_at = now()
    where id = target_record.id;

    -- Cascade delete via auth.users. All public.* FKs to auth.users
    -- (profiles, devices.owner_id, account_deletion_requests.user_id,
    -- etc.) are ON DELETE CASCADE per the existing schema.
    delete from auth.users where id = target_record.user_id;

    processed_count := processed_count + 1;
  end loop;

  return processed_count;
end;
$$;

comment on function public.process_pending_account_deletions is
  'Theme 5.4 follow-up. Daily cron job; deletes auth.users for any account_deletion_requests row in pending/in_review status older than 7 days. Cascade removes all public.* data. Users have 7 days to email support to cancel.';

do $$
declare
  existing_job bigint;
begin
  select jobid into existing_job from cron.job
    where jobname = 'addone-process-account-deletions';
  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;
end $$;

select cron.schedule(
  'addone-process-account-deletions',
  '30 2 * * *',
  $$select public.process_pending_account_deletions()$$
);
