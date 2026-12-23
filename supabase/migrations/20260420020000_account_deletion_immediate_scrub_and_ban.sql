-- Account deletion UX fix (Lane 3 real-hardware feedback, 2026-04-19):
-- the user tapped Delete, the physical board factory-reset + went to AP
-- mode (good), but the session stayed signed in AND a friend viewing the
-- shared board still saw the deleted user's avatar / name / board stats
-- because device_memberships + profiles were only torn down at the 7-day
-- cron.
--
-- Fix: make the account LOOK deleted to the user and friends the moment
-- they tap, while keeping the 7-day admin recovery window on the
-- auth.users row itself.
--
-- Adds scrub_user_for_pending_deletion(user_id) which:
--   1) Blanks the public.profiles row (display_name, first/last, username,
--      avatar_url). Friends' realtime subscription on device_memberships
--      fires when memberships are dropped a step later, triggering a
--      refetch that joins the now-blank profile.
--   2) Deletes every device_memberships row for devices this user owns
--      AND every row where this user is a viewer. Viewers' Friends tabs
--      invalidate immediately via the memberships realtime channel.
--   3) Sets auth.users.banned_until = now() + 7 days. Blocks fresh sign-in
--      for the next 7 days. Existing JWTs on other devices keep working
--      until next refresh — typically ≤1 hour — at which point refresh
--      fails, onAuthStateChange fires SIGNED_OUT, app routes to sign-in.
--
-- Wired into request_account_deletion at tap time, AFTER the
-- factory-reset fan-out (which reads memberships) but BEFORE returning
-- to the caller. Also re-called on the "already_open" branch so a second
-- tap repairs any partial first run.
--
-- Cancellation model (simple for launch): admin sets
-- request.status = 'cancelled' and NULLs banned_until on auth.users. The
-- user gets a blank account back — profile and memberships are gone.
-- Document trade-off in the cancellation email; we prefer a clean-slate
-- recovery over carrying a soft-delete/restore model into launch.

create or replace function public.scrub_user_for_pending_deletion(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if p_user_id is null then
    return;
  end if;

  update public.profiles
  set
    display_name = 'Former AddOne user',
    first_name = null,
    last_name = null,
    username = null,
    avatar_url = null,
    updated_at = now()
  where user_id = p_user_id;

  delete from public.device_memberships
  where user_id = p_user_id
     or device_id in (
       select dm.device_id
       from public.device_memberships dm
       where dm.user_id = p_user_id
         and dm.role = 'owner'
     );

  update auth.users
  set banned_until = now() + interval '7 days'
  where id = p_user_id;
end;
$$;

comment on function public.scrub_user_for_pending_deletion is
  'Lane 3 fix (2026-04-19): called by request_account_deletion at tap time so the account LOOKS deleted immediately to the user and their friends while keeping the 7-day admin recovery grace on auth.users itself. Blanks the profiles row, drops all device_memberships touching this user (owner + viewer), and sets auth.users.banned_until = now()+7d to block fresh sign-in.';

revoke all on function public.scrub_user_for_pending_deletion(uuid) from public;
-- Intentionally NOT granted to authenticated. Only callable from other
-- SECURITY DEFINER RPCs in this schema (request_account_deletion).

-- ─── Re-wire request_account_deletion to call scrub + factory-reset ─────
-- Order matters: queue_factory_reset_for_user_devices reads
-- device_memberships to find the user's boards, so it must run BEFORE
-- scrub drops those rows.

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

    -- Re-queue factory resets in case the original request's resets never
    -- landed (device was offline, RPC rejected, etc.). Idempotent via
    -- deterministic request_key inside the helper.
    perform public.queue_factory_reset_for_user_devices(current_user_id);
    -- Idempotent: scrub again in case the first run was partial (crash,
    -- network hiccup mid-transaction). Re-blanks an already-blank profile
    -- and re-deletes already-gone memberships as no-ops.
    perform public.scrub_user_for_pending_deletion(current_user_id);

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

  -- Queue factory_reset commands FIRST (reads memberships to find
  -- devices), then scrub (drops those memberships). Both run inside
  -- the RPC transaction so if either raises, the request row rolls
  -- back too.
  perform public.queue_factory_reset_for_user_devices(current_user_id);
  perform public.scrub_user_for_pending_deletion(current_user_id);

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

-- ─── Public helper: "is this email pending deletion?" ──────────────────
-- So sign-in.tsx can show a specific, actionable error after OTP verify
-- fails with the generic "invalid code" that Supabase returns when
-- banned_until is set. Callable by anon (pre-auth) but only returns a
-- boolean + requested-at date — no name, no user_id, no profile data —
-- so it leaks no more than the OTP-accepted-then-rejected signal already
-- does.

create or replace function public.is_email_pending_deletion(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  normalized_email text := nullif(trim(lower(p_email)), '');
  target_user_id uuid;
  latest_request public.account_deletion_requests;
begin
  if normalized_email is null then
    return jsonb_build_object('pending', false);
  end if;

  select u.id
  into target_user_id
  from auth.users u
  where lower(u.email) = normalized_email
  limit 1;

  if target_user_id is null then
    return jsonb_build_object('pending', false);
  end if;

  select *
  into latest_request
  from public.account_deletion_requests r
  where r.user_id = target_user_id
    and r.status in ('pending', 'in_review')
  order by r.last_requested_at desc
  limit 1;

  if not found then
    return jsonb_build_object('pending', false);
  end if;

  return jsonb_build_object(
    'pending', true,
    'last_requested_at', latest_request.last_requested_at,
    'completes_at', latest_request.last_requested_at + interval '7 days'
  );
end;
$$;

revoke all on function public.is_email_pending_deletion(text) from public;
grant execute on function public.is_email_pending_deletion(text) to anon, authenticated;
