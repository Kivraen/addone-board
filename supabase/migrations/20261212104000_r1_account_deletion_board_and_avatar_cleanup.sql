begin;

-- R1 (rebuild plan): account deletion must not leave a board, or a photo,
-- behind in a usable state.
--
-- Before: scrub_user_for_pending_deletion deleted the memberships of every
-- board the user owned and stopped there. The board stayed "active" with its
-- credential, its broker password and its history attached but no owner, so
-- the next account to claim it by ID took it over while the old board kept
-- authenticating. The profile photo object was never removed.
--
-- Now the deletion request puts every board the user owns into
-- pending_device_reset: memberships, share requests and share codes are
-- revoked at once and nobody owns the board, but the board keeps its
-- credential and broker password so it can still pull the queued
-- factory_reset command, which is what the app promises ("the reset will run
-- when it reconnects"). The removal is finished by whichever comes first:
--   * the board reports the reset (report_device_factory_reset finalizes a
--     pending removal), or
--   * the account's 7-day mark (process_pending_account_deletions).
-- Finishing revokes the broker password, clears the credential, detaches the
-- history and marks the device removed.
--
-- In the window the board cannot be taken by ID: redeem refuses a caller that
-- does not present the stored credential, and claim_device is closed.
--
-- Also fixed here: the old scrub matched "role = owner" without a status, so
-- a user who had owned a board in the past (membership since revoked by a
-- transfer) deleted the current owner's membership when they deleted their
-- own account.

-- ---------------------------------------------------------------------------
-- Photo objects
-- ---------------------------------------------------------------------------

-- Removes the rows Storage serves the user's photo from. Newer Storage
-- versions refuse a direct DELETE unless storage.allow_delete_query is set
-- for the transaction, so it is set here and put back. Failure must never
-- block an account deletion, so any error is reported as a warning.
--
-- Deleting the row stops the file being served and listed. It does not erase
-- the stored bytes; only the Storage API does that (see the R1 report).
create or replace function public.remove_profile_avatar_objects(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_count integer := 0;
begin
  if p_user_id is null then
    return 0;
  end if;

  begin
    perform set_config('storage.allow_delete_query', 'true', true);

    delete from storage.objects objects
    where objects.bucket_id = 'profile-avatars'
      and (storage.foldername(objects.name))[1] = p_user_id::text;

    get diagnostics removed_count = row_count;

    perform set_config('storage.allow_delete_query', 'false', true);
  exception
    when others then
      raise warning 'Could not remove profile avatar objects for %: %', p_user_id, sqlerrm;
      return 0;
  end;

  return removed_count;
end;
$$;

revoke all on function public.remove_profile_avatar_objects(uuid) from public, anon, authenticated;
grant execute on function public.remove_profile_avatar_objects(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Boards
-- ---------------------------------------------------------------------------

-- Boards this account deletion is responsible for: every board the user owns
-- now, and any board still attached to history the user owns with no other
-- owner (the state the hold below, or a scrub that ran before this
-- migration, leaves behind).
create or replace function public.account_deletion_device_ids(p_user_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(devices.id order by devices.id), '{}'::uuid[])
  from public.devices devices
  where p_user_id is not null
    and devices.account_removal_state <> 'removed'
    and (
      exists (
        select 1
        from public.device_memberships memberships
        where memberships.device_id = devices.id
          and memberships.user_id = p_user_id
          and memberships.role = 'owner'
          and memberships.status = 'approved'
      )
      or (
        devices.board_id in (
          select boards.id
          from public.boards boards
          where boards.owner_user_id = p_user_id
        )
        and not exists (
          select 1
          from public.device_memberships memberships
          where memberships.device_id = devices.id
            and memberships.user_id <> p_user_id
            and memberships.role = 'owner'
            and memberships.status = 'approved'
        )
      )
    )
$$;

revoke all on function public.account_deletion_device_ids(uuid) from public, anon, authenticated;
grant execute on function public.account_deletion_device_ids(uuid) to service_role;

-- Deletion request time. Access is revoked now; the board keeps its
-- credential and broker password until it reports the reset or the deadline
-- passes. Returns the device ids.
create or replace function public.hold_devices_for_account_deletion(
  p_user_id uuid,
  p_deadline_at timestamptz default null
)
returns uuid[]
language plpgsql
security definer
set search_path = public
as $$
declare
  held_device_ids uuid[];
  effective_deadline timestamptz := coalesce(p_deadline_at, now() + interval '7 days');
begin
  if p_user_id is null then
    return '{}'::uuid[];
  end if;

  -- Needs the owner memberships, so it runs before they are revoked. A second
  -- call finds the command by its request key and does nothing.
  perform public.queue_factory_reset_for_user_devices(p_user_id);

  held_device_ids := public.account_deletion_device_ids(p_user_id);

  if coalesce(array_length(held_device_ids, 1), 0) = 0 then
    return '{}'::uuid[];
  end if;

  update public.device_memberships memberships
  set
    status = 'revoked',
    approved_at = coalesce(memberships.approved_at, now()),
    approved_by_user_id = coalesce(memberships.approved_by_user_id, p_user_id)
  where memberships.device_id = any(held_device_ids)
    and memberships.status = 'approved';

  update public.device_share_requests requests
  set
    status = 'cancelled',
    responded_at = coalesce(requests.responded_at, now()),
    approved_by_user_id = coalesce(requests.approved_by_user_id, p_user_id)
  where requests.device_id = any(held_device_ids)
    and requests.status = 'pending';

  update public.device_share_codes share_codes
  set
    is_active = false,
    expires_at = coalesce(share_codes.expires_at, now())
  where share_codes.device_id = any(held_device_ids);

  update public.devices devices
  set
    account_removal_state = 'pending_device_reset',
    account_removal_mode = 'remote_reset_remove',
    account_removal_requested_at = coalesce(devices.account_removal_requested_at, now()),
    account_removal_deadline_at = effective_deadline,
    account_removal_completed_at = null,
    account_removal_completion = null
  where devices.id = any(held_device_ids);

  return held_device_ids;
end;
$$;

revoke all on function public.hold_devices_for_account_deletion(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.hold_devices_for_account_deletion(uuid, timestamptz) to service_role;

-- The 7-day mark. Finishes the removal of every board the deletion is still
-- holding: broker password revoked, credential cleared, history detached,
-- device marked removed.
create or replace function public.finalize_devices_for_account_deletion(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device_id uuid;
  finalized_count integer := 0;
begin
  foreach target_device_id in array public.account_deletion_device_ids(p_user_id)
  loop
    perform public.finalize_device_account_removal(
      p_device_id => target_device_id,
      p_actor_user_id => null,
      p_completion => 'timeout'
    );
    finalized_count := finalized_count + 1;
  end loop;

  return finalized_count;
end;
$$;

revoke all on function public.finalize_devices_for_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.finalize_devices_for_account_deletion(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- scrub_user_for_pending_deletion
-- ---------------------------------------------------------------------------

create or replace function public.scrub_user_for_pending_deletion(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  held_device_ids uuid[];
  deletion_deadline timestamptz;
begin
  if p_user_id is null then
    return;
  end if;

  select max(requests.last_requested_at) + interval '7 days'
  into deletion_deadline
  from public.account_deletion_requests requests
  where requests.user_id = p_user_id
    and requests.status in ('pending', 'in_review');

  perform public.queue_email_vendor_deletion_for_user(
    p_user_id,
    'brevo',
    jsonb_build_object('source', 'scrub_user_for_pending_deletion')
  );

  perform public.suppress_email_lifecycle_for_user(
    p_user_id,
    'account_deletion_requested',
    jsonb_build_object('source', 'scrub_user_for_pending_deletion')
  );

  delete from public.feedback_survey_responses
  where user_id = p_user_id;

  delete from public.feedback_survey_tokens
  where user_id = p_user_id;

  update public.profiles
  set
    display_name = 'Former AddOne user',
    first_name = null,
    last_name = null,
    username = null,
    avatar_url = null,
    updated_at = now()
  where user_id = p_user_id;

  perform public.remove_profile_avatar_objects(p_user_id);

  -- Access to the user's boards ends now. Each board keeps its credential
  -- until it reports the factory reset or the 7-day mark passes.
  held_device_ids := public.hold_devices_for_account_deletion(p_user_id, deletion_deadline);

  -- Drop the user's own membership rows everywhere, and every row on the
  -- boards just put on hold. Boards the user merely used to own are not
  -- touched.
  delete from public.device_memberships memberships
  where memberships.user_id = p_user_id
     or memberships.device_id = any(held_device_ids);

  update auth.users
  set banned_until = now() + interval '7 days'
  where id = p_user_id;

  delete from auth.refresh_tokens where user_id = p_user_id::text;
  delete from auth.sessions where user_id = p_user_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- process_pending_account_deletions: finishes the board removals before the
-- auth.users row (and everything that cascades from it) is deleted
-- ---------------------------------------------------------------------------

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
    -- Last chance before auth.users cascades remove user-linked rows.
    -- A board that never came back online is detached here.
    perform public.finalize_devices_for_account_deletion(target_record.user_id);
    perform public.remove_profile_avatar_objects(target_record.user_id);
    perform public.queue_email_vendor_deletion_for_user(
      target_record.user_id,
      'brevo',
      jsonb_build_object('source', 'process_pending_account_deletions')
    );

    update public.account_deletion_requests
    set status = 'completed',
        resolved_at = now(),
        updated_at = now()
    where id = target_record.id;

    delete from auth.users where id = target_record.user_id;

    processed_count := processed_count + 1;
  end loop;

  -- Safety net: a held board whose account row is already gone.
  for target_record in
    select devices.id
    from public.devices devices
    where devices.account_removal_state = 'pending_device_reset'
      and devices.account_removal_deadline_at <= now()
      and not exists (
        select 1
        from public.device_memberships memberships
        where memberships.device_id = devices.id
          and memberships.role = 'owner'
          and memberships.status = 'approved'
      )
  loop
    perform public.finalize_device_account_removal(
      p_device_id => target_record.id,
      p_actor_user_id => null,
      p_completion => 'timeout'
    );
  end loop;

  return processed_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- One-time repair of rows left by deletions that ran before this migration
-- ---------------------------------------------------------------------------

do $$
declare
  target_device_id uuid;
  target_user_id uuid;
  held_deadline timestamptz;
  repaired_devices integer := 0;
  removed_objects integer := 0;
  object_count integer := 0;
begin
  -- A board with history attached but no approved owner can only come from a
  -- scrubbed or deleted account. If that account is still inside its 7 days
  -- the board is held like a new request would hold it; otherwise the removal
  -- is finished now.
  for target_device_id, held_deadline in
    select
      devices.id,
      (
        select max(requests.last_requested_at) + interval '7 days'
        from public.boards boards
        join public.account_deletion_requests requests
          on requests.user_id = boards.owner_user_id
        where boards.id = devices.board_id
          and requests.status in ('pending', 'in_review')
      )
    from public.devices devices
    where devices.board_id is not null
      and devices.account_removal_state = 'active'
      and not exists (
        select 1
        from public.device_memberships memberships
        where memberships.device_id = devices.id
          and memberships.role = 'owner'
          and memberships.status = 'approved'
      )
  loop
    if held_deadline is not null and held_deadline > now() then
      update public.device_share_requests requests
      set status = 'cancelled', responded_at = coalesce(requests.responded_at, now())
      where requests.device_id = target_device_id
        and requests.status = 'pending';

      update public.device_share_codes share_codes
      set is_active = false, expires_at = coalesce(share_codes.expires_at, now())
      where share_codes.device_id = target_device_id;

      update public.devices devices
      set
        account_removal_state = 'pending_device_reset',
        account_removal_mode = 'remote_reset_remove',
        account_removal_requested_at = coalesce(devices.account_removal_requested_at, now()),
        account_removal_deadline_at = held_deadline,
        account_removal_completed_at = null,
        account_removal_completion = null
      where devices.id = target_device_id;
    else
      perform public.finalize_device_account_removal(
        p_device_id => target_device_id,
        p_actor_user_id => null,
        p_completion => 'account_only'
      );
    end if;
    repaired_devices := repaired_devices + 1;
  end loop;

  -- Photos of accounts already waiting for deletion.
  for target_user_id in
    select distinct requests.user_id
    from public.account_deletion_requests requests
    where requests.status in ('pending', 'in_review')
      and requests.user_id is not null
  loop
    removed_objects := removed_objects + public.remove_profile_avatar_objects(target_user_id);
  end loop;

  -- Photos whose account no longer exists. Only names whose first folder is
  -- a user id are considered; anything else in the bucket is left alone.
  begin
    perform set_config('storage.allow_delete_query', 'true', true);

    delete from storage.objects objects
    where objects.bucket_id = 'profile-avatars'
      and (storage.foldername(objects.name))[1]
        ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and not exists (
        select 1
        from auth.users users
        where users.id::text = (storage.foldername(objects.name))[1]
      );

    get diagnostics object_count = row_count;
    removed_objects := removed_objects + object_count;

    perform set_config('storage.allow_delete_query', 'false', true);
  exception
    when others then
      raise warning 'Could not remove orphaned profile avatar objects: %', sqlerrm;
  end;

  raise notice 'R1 account deletion repair: % ownerless board(s) held or detached, % avatar object(s) removed.',
    repaired_devices, removed_objects;
end;
$$;

commit;
