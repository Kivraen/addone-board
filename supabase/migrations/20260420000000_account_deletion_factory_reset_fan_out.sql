-- Close the two gaps surfaced by Lane 3 end-to-end testing 2026-04-19:
--
-- Gap 1: client-side factory-reset fan-out in app/account-deletion.tsx
--   called request_device_factory_reset_from_app (an RPC that checks
--   is_device_owner). That check can reject in edge cases (membership
--   approval races post-re-onboarding, etc.) leaving the physical
--   board untouched with no retry. Observed today: "Factory reset
--   queued on 0 of 1 board(s)".
--
-- Gap 2: process_pending_account_deletions() only deletes auth.users.
--   Memberships cascade away via FK, but devices survive with zero
--   memberships — orphaned, still publishing snapshots, physical
--   board still has the old user's history.
--
-- Fix: server-side SECURITY DEFINER helper that queues a
-- factory_reset command per owned device (bypasses is_device_owner
-- since we're acting FOR the user being deleted). Wired into both
-- request_account_deletion (runs at tap time, immediate) and
-- process_pending_account_deletions (runs at 7-day cron, safety net).

create or replace function public.queue_factory_reset_for_user_devices(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  queued_count integer := 0;
  target_device_id uuid;
begin
  if p_user_id is null then
    return 0;
  end if;

  for target_device_id in
    select distinct dm.device_id
    from public.device_memberships dm
    join public.devices d on d.id = dm.device_id
    where dm.user_id = p_user_id
      and dm.role = 'owner'
      and dm.status = 'approved'
      and d.account_removal_state = 'active'
  loop
    begin
      perform public.queue_device_command(
        p_device_id => target_device_id,
        p_kind => 'factory_reset',
        p_payload => jsonb_build_object(
          'remove_from_owner', true,
          'source', 'account_deletion'
        ),
        -- Deterministic request_key per (user, device) so re-entering the
        -- helper (e.g. cron safety-net after client-side attempt) is
        -- idempotent — second call just no-ops against the unique index.
        p_request_key => 'acct-del-' || p_user_id::text || '-' || target_device_id::text
      );
      queued_count := queued_count + 1;
    exception when unique_violation then
      -- Already queued for this user+device pair. Count it as handled.
      queued_count := queued_count + 1;
    when others then
      -- Any other error (device vanished mid-transaction, etc.): skip,
      -- don't let one bad device block the whole fan-out.
      null;
    end;
  end loop;

  return queued_count;
end;
$$;

comment on function public.queue_factory_reset_for_user_devices is
  'Theme 5.4 follow-up (Lane 3 fix). Queues a factory_reset command for every device the user owns (membership role=owner, status=approved, device active). SECURITY DEFINER so it bypasses the is_device_owner check that request_device_factory_reset_from_app uses — callers are trusted paths (account-deletion RPC, cron cascade).';

revoke all on function public.queue_factory_reset_for_user_devices(uuid) from public;
-- Intentionally NOT granted to authenticated: this bypasses ownership
-- checks and must only be callable by other SECURITY DEFINER functions
-- in the public schema (request_account_deletion,
-- process_pending_account_deletions). Those run with their own definer
-- privileges, so they can call this regardless of grants.

-- ─── Wire into request_account_deletion ──────────────────────────────
-- Now the tap in the app is sufficient to queue factory_resets — no
-- more reliance on the client-side fan-out. The client-side fan-out in
-- app/account-deletion.tsx can be kept as defense-in-depth but is no
-- longer required for correctness.

create or replace function public.request_account_deletion(
  p_note text default null,
  p_source text default 'in_app'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  current_email text := nullif(trim(coalesce(auth.jwt() ->> 'email', '')), '');
  normalized_note text := nullif(trim(p_note), '');
  normalized_source text := coalesce(nullif(trim(p_source), ''), 'in_app');
  existing_request public.account_deletion_requests;
  created_request public.account_deletion_requests;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into existing_request
  from public.account_deletion_requests requests
  where requests.user_id = current_user_id
    and requests.status in ('pending', 'in_review')
  order by requests.created_at desc
  limit 1
  for update;

  if found then
    update public.account_deletion_requests requests
    set
      last_requested_at = now(),
      note = coalesce(normalized_note, requests.note),
      source = normalized_source,
      requested_email = coalesce(requests.requested_email, current_email),
      metadata = requests.metadata || jsonb_build_object('request_origin', normalized_source)
    where requests.id = existing_request.id
    returning * into existing_request;

    -- Re-queue factory resets in case the original request's resets
    -- never landed (device was offline, RPC rejected, etc.). Idempotent.
    perform public.queue_factory_reset_for_user_devices(current_user_id);

    return jsonb_build_object(
      'already_open', true,
      'last_requested_at', existing_request.last_requested_at,
      'request_id', existing_request.id,
      'requested_at', existing_request.created_at,
      'requested_email', existing_request.requested_email,
      'status', existing_request.status
    );
  end if;

  insert into public.account_deletion_requests (
    user_id,
    requested_email,
    note,
    source,
    metadata
  )
  values (
    current_user_id,
    current_email,
    normalized_note,
    normalized_source,
    jsonb_build_object('request_origin', normalized_source)
  )
  returning * into created_request;

  -- Fan-out factory_reset commands server-side. Guaranteed to run as
  -- long as the RPC call itself succeeded — doesn't depend on the app
  -- making additional calls.
  perform public.queue_factory_reset_for_user_devices(current_user_id);

  return jsonb_build_object(
    'already_open', false,
    'last_requested_at', created_request.last_requested_at,
    'request_id', created_request.id,
    'requested_at', created_request.created_at,
    'requested_email', created_request.requested_email,
    'status', created_request.status
  );
end;
$$;

-- ─── Wire into the cron cascade as a safety net ──────────────────────
-- If the user was offline or the devices were not yet claimed when the
-- request fired, the tap-time fan-out may have queued zero commands.
-- Re-fire at cascade time so we get one more chance before wiping
-- auth.users and memberships.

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
    -- LAST chance to queue factory_resets before memberships cascade
    -- away with the auth.users delete. Idempotent via request_key.
    perform public.queue_factory_reset_for_user_devices(target_record.user_id);

    -- Mark completed FIRST so a crash mid-delete doesn't leave a row
    -- that re-processes on the next cron tick.
    update public.account_deletion_requests
    set status = 'completed',
        resolved_at = now(),
        updated_at = now()
    where id = target_record.id;

    -- Cascade delete via auth.users. All public.* FKs to auth.users
    -- (profiles, device_memberships, account_deletion_requests, etc.)
    -- are ON DELETE CASCADE per the existing schema. Devices survive
    -- (no FK to auth.users) but their factory_reset commands are
    -- already queued from above — the physical device will apply them
    -- next time it's online, regardless of whether its owner row
    -- still exists.
    delete from auth.users where id = target_record.user_id;

    processed_count := processed_count + 1;
  end loop;

  return processed_count;
end;
$$;
