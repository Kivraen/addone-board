begin;

-- C1, data model 8: account deletion also clears the community.
--
-- community_scrub_user(user) runs inside scrub_user_for_pending_deletion (at
-- the deletion request, the same moment every other trace is blanked):
--   * the handle goes to held_handles for
--     community_settings.handle_hold_after_deletion (30 days), so nobody can
--     take it and pose as the person;
--   * every follow by the person and of the person's boards, every request
--     and decline either way, every block either way, the person's
--     rate-limit rows;
--   * the person's boards back to private, community_joined_at and
--     handle_changed_at cleared.
-- The projection revokes the viewer rows that depended on those follows
-- (devices locked in id order first). Reports about the person are kept for
-- moderation until the account row is deleted (cascade); reports the person
-- filed keep the report with the reporter set to null at that point.
--
-- scrub_user_for_pending_deletion: body from 20261212104000 (the newest
-- definition) with one added call.

create or replace function public.community_scrub_user(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  old_handle text;
  affected_device_ids uuid[];
begin
  if p_user_id is null then
    return;
  end if;

  select coalesce(array_agg(distinct devices.id order by devices.id), '{}'::uuid[])
  into affected_device_ids
  from public.devices devices
  where devices.board_id in (
    select boards.id from public.boards boards where boards.owner_user_id = p_user_id
    union
    select follows.board_id from public.board_follows follows where follows.follower_user_id = p_user_id
  );

  perform public.community_lock_devices(affected_device_ids);

  select lower(profiles.username) into old_handle
  from public.profiles profiles
  where profiles.user_id = p_user_id;

  if old_handle is not null then
    insert into public.held_handles (handle, held_until)
    values (old_handle, now() + settings.handle_hold_after_deletion)
    on conflict (handle) do update set held_until = greatest(held_handles.held_until, excluded.held_until);
  end if;

  delete from public.board_follows follows
  where follows.follower_user_id = p_user_id
     or follows.board_id in (select boards.id from public.boards boards where boards.owner_user_id = p_user_id);

  delete from public.follow_requests requests
  where requests.requester_user_id = p_user_id
     or requests.owner_user_id = p_user_id;

  delete from public.follow_declines declines
  where declines.requester_user_id = p_user_id
     or declines.owner_user_id = p_user_id;

  delete from public.user_blocks blocks
  where blocks.blocker_user_id = p_user_id
     or blocks.blocked_user_id = p_user_id;

  delete from public.community_actions actions
  where actions.user_id = p_user_id;

  update public.boards boards
  set visibility = 'private'
  where boards.owner_user_id = p_user_id
    and boards.visibility <> 'private';

  update public.profiles profiles
  set community_joined_at = null,
      handle_changed_at = null
  where profiles.user_id = p_user_id;
end;
$$;

revoke all on function public.community_scrub_user(uuid) from public, anon, authenticated;
grant execute on function public.community_scrub_user(uuid) to service_role;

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

  -- C1: follows, requests, declines, blocks, rate-limit rows, board
  -- visibility and the community fields; the handle is held. Runs before the
  -- profile is blanked because it reads the handle.
  perform public.community_scrub_user(p_user_id);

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

commit;
