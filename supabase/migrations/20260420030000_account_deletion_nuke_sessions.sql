-- Follow-up to 20260420020000: the simulator (a second device signed in
-- as the same user) stayed in a zombie "setup your device" state after
-- the primary phone tapped Delete. Why: banned_until blocks NEW sign-ins
-- and refresh_token exchanges, but the simulator's existing JWT was
-- still valid for up to ~55 minutes until the Supabase JS client tried
-- to auto-refresh. During that window, the app saw no devices (we
-- deleted the memberships) but had a session, so it routed to
-- "no-device home" instead of sign-in.
--
-- Fix: nuke the user's refresh_tokens + sessions in the scrub. Any
-- refresh attempt on any device will immediately fail, which the JS
-- client surfaces as SIGNED_OUT via onAuthStateChange, triggering the
-- app's existing teardown + redirect to /sign-in. Paired with a
-- client-side revalidation on membership-change events (see
-- providers/cloud-realtime-provider.tsx) so the signed-out state kicks
-- in the moment the friend-visibility refetch fires instead of waiting
-- for the natural refresh cycle.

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

  -- Kill every active session + refresh token. A token refresh attempt
  -- on any device now errors immediately (no session row to exchange
  -- against), the JS client emits SIGNED_OUT, and teardownSignedInState
  -- routes the user to /sign-in. Without this, a second device stays
  -- on a zombie JWT for up to the token-expiry window.
  delete from auth.refresh_tokens where user_id = p_user_id::text;
  delete from auth.sessions where user_id = p_user_id;
end;
$$;
