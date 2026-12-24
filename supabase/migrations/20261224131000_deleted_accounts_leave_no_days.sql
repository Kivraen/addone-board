-- One account whose deletion fails no longer holds back all others, and the
-- board of a deleted account keeps neither habit name, time zone nor days.
-- Way back: Docs/ops/server-changes-2026-12-24.md.

begin;

create or replace function public.erase_boards_of_deleted_accounts()
returns integer language plpgsql security definer set search_path = public as $$
declare
  target uuid[];
begin
  -- Locked, so that nobody can claim one of them until its days are gone. One that is being
  -- claimed right now is skipped.
  select coalesce(array_agg(chosen.id), '{}') into target
  from (
  select devices.id
  from public.devices devices
  where devices.account_removal_state = 'removed'
    and devices.board_id is null
    -- set while the account that removed the board still exists
    and devices.reclaim_user_id is null
    -- past the 7 days in which a deletion can be called off
    and devices.account_removal_completed_at < now() - interval '8 days'
    and not exists (
      select 1 from public.device_memberships memberships
      where memberships.device_id = devices.id and memberships.role = 'owner'
    )
    and exists (select 1 from public.device_day_states states where states.device_id = devices.id)
  for update of devices skip locked
  ) chosen;

  delete from public.device_day_states where device_id = any(target);
  delete from public.device_day_events where device_id = any(target);
  delete from public.device_runtime_snapshots where device_id = any(target);
  delete from public.device_commands where device_id = any(target);
  update public.devices set name = 'AddOne', timezone = 'UTC', palette_preset = 'classic', palette_custom = '{}'::jsonb
  where id = any(target);
  return coalesce(array_length(target, 1), 0);
end; $$;
revoke all on function public.erase_boards_of_deleted_accounts() from public, anon, authenticated;
do $$ begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed; addone-erase-boards-of-deleted-accounts was not scheduled.';
  else
    perform cron.schedule('addone-erase-boards-of-deleted-accounts', '55 2 * * *', 'select public.erase_boards_of_deleted_accounts()');
  end if;
end $$;

-- A failed deletion only leaves a warning in the log. This job fails when one is
-- two days late, so it counts as a failed job in the status mail.
create or replace function public.check_overdue_account_deletions()
returns void language plpgsql security definer set search_path = public as $$
declare
  late integer;
begin
  select count(*) into late from public.account_deletion_requests
  where status in ('pending', 'in_review') and last_requested_at < now() - interval '9 days';
  if late > 0 then
    raise exception '% account deletion(s) are overdue; see the warnings of process_pending_account_deletions', late;
  end if;
end; $$;
revoke all on function public.check_overdue_account_deletions() from public, anon, authenticated;

do $$ begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed; addone-check-account-deletions was not scheduled.';
  else
    perform cron.schedule('addone-check-account-deletions', '45 4 * * *', 'select public.check_overdue_account_deletions()');
  end if;
end $$;

create or replace function public.process_pending_account_deletions()
returns integer language plpgsql security definer set search_path = public, auth as $$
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
    begin
      perform public.finalize_devices_for_account_deletion(target_record.user_id);
      perform public.remove_profile_avatar_objects(target_record.user_id);
      perform public.queue_email_vendor_deletion_for_user(
        target_record.user_id, 'brevo',
        jsonb_build_object('source', 'process_pending_account_deletions')
      );
      update public.account_deletion_requests
      set status = 'completed', resolved_at = now(), updated_at = now()
      where id = target_record.id;
      delete from auth.users where id = target_record.user_id;
      processed_count := processed_count + 1;
    exception when others then
      -- Stays pending and is tried again tomorrow.
      raise warning 'Account deletion request % failed: %', target_record.id, sqlerrm;
    end;
  end loop;

  for target_record in
    select devices.id
    from public.devices devices
    where devices.account_removal_state = 'pending_device_reset'
      and devices.account_removal_deadline_at <= now()
      and not exists (
        select 1 from public.device_memberships memberships
        where memberships.device_id = devices.id
          and memberships.role = 'owner'
          and memberships.status = 'approved'
      )
  loop
    perform public.finalize_device_account_removal(
      p_device_id => target_record.id, p_actor_user_id => null, p_completion => 'timeout'
    );
  end loop;
  return processed_count;
end; $$;

commit;
