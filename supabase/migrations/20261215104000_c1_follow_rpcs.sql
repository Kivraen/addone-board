begin;

-- C1, data model 3 (RPCs). Every function is SECURITY DEFINER with a fixed
-- search_path, returns only the columns listed, and is executable by
-- authenticated only. Clients have no privilege on the tables behind them.
--
-- Person identifiers are user ids. A caller learns a user id only from a
-- relationship it already has (its followers, its requests, the people it
-- follows) or from a community read (search_community, get_community_person,
-- list_community_boards), which lists joined, findable people only.
--
--   follow_person(user_id)            public boards: followed at once;
--                                     by-request boards: one request per
--                                     person pair. Answers the same
--                                     'unavailable' for unknown, not joined,
--                                     suspended, blocked (either way),
--                                     private-only and cooldown. Every call is
--                                     counted (follows and requests 100/day).
--   cancel_follow_request(owner)
--   unfollow_person(owner)            every board of that owner
--   approve_follow_request(requester) grants every by-request and public
--                                     board of the caller, plus the board of a
--                                     share-code request
--   decline_follow_request(requester) starts the 30-day cooldown
--   remove_follower(follower)         every board of the caller
--   set_follow_flash(board, ...)      the follower's flash preferences; the
--                                     only way a community follow starts to
--                                     flash (off by default, finding 3);
--                                     flash_setting_changes_per_hour (60)
--   list_following(), list_my_followers(), list_incoming_follow_requests()
--
-- Provisional answer 1: following a person is one tap; the database keeps a
-- row per board. Provisional answer 3: new follows need a joined follower
-- (community_settings.require_joined_follower). Provisional answer 4: at most
-- community_settings.max_following_boards boards per follower (share-code
-- follows are not refused by it).
--
-- Not decided by the design, chosen here (see the C1 report): a board the
-- owner opens up later is not added to existing followers automatically;
-- following the person again requests or follows it.

-- Avatar URL as shown to other people (security review finding 2): only
-- when the WHOLE stored string is this project's public URL of the person's
-- own photo, community_settings.avatar_public_url_prefix || user_id ||
-- '/avatar', with at most the app's cache key '?v=<digits>' after it.
-- Anything else (a URL a client wrote directly into profiles.avatar_url,
-- which could point at a tracking server, or carry this path inside another
-- host's URL) is null, and so is every avatar while the prefix is not set.
-- p_listing: Everyone and search, which follow
-- community_settings.show_avatars_in_listings (provisional answer 9).
create or replace function public.community_avatar_url(p_user_id uuid, p_avatar_url text, p_listing boolean default false)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_avatar_url is null or p_user_id is null or settings.avatar_public_url_prefix is null then null
    when p_listing and not settings.show_avatars_in_listings then null
    when left(p_avatar_url, char_length(settings.avatar_public_url_prefix || p_user_id::text || '/avatar'))
           = settings.avatar_public_url_prefix || p_user_id::text || '/avatar'
      and substr(p_avatar_url, char_length(settings.avatar_public_url_prefix || p_user_id::text || '/avatar') + 1)
           ~ '^(\?v=[0-9]{1,20})?$'
      then p_avatar_url
    else null
  end
  from public.community_current_settings() settings;
$$;

revoke all on function public.community_avatar_url(uuid, text, boolean) from public, anon, authenticated;

-- Boards of an owner that carry a device, by visibility.
create or replace function public.community_owner_boards(p_owner_user_id uuid, p_visibilities public.board_visibility[])
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select boards.id
  from public.boards boards
  where boards.owner_user_id = p_owner_user_id
    and boards.archived_at is null
    and boards.visibility = any(p_visibilities)
    and exists (
      select 1
      from public.devices devices
      join public.device_memberships owners
        on owners.device_id = devices.id
       and owners.role = 'owner'
       and owners.status = 'approved'
       and owners.user_id = p_owner_user_id
      where devices.board_id = boards.id
    )
  order by boards.created_at, boards.id;
$$;

revoke all on function public.community_owner_boards(uuid, public.board_visibility[]) from public, anon, authenticated;

-- Inserts follows of p_follower on p_board_ids, respecting the following cap
-- unless p_source is 'legacy'. Returns how many rows were added.
create or replace function public.community_add_follows(
  p_follower_user_id uuid,
  p_board_ids uuid[],
  p_source text default 'community'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  room integer;
  added integer := 0;
begin
  if p_follower_user_id is null or coalesce(array_length(p_board_ids, 1), 0) = 0 then
    return 0;
  end if;

  if p_source = 'legacy' then
    room := 2147483647;
  else
    room := settings.max_following_boards - (
      select count(*) from public.board_follows follows where follows.follower_user_id = p_follower_user_id
    );
  end if;

  if room <= 0 then
    return 0;
  end if;

  -- Finding 3: a community follow starts with flash off; a share-code follow
  -- flashes, as share-code viewers always did.
  insert into public.board_follows (follower_user_id, board_id, source, flash_enabled)
  select p_follower_user_id, candidate.board_id, p_source, p_source = 'legacy'
  from (
    select distinct unnest(p_board_ids) as board_id
  ) candidate
  join public.boards boards
    on boards.id = candidate.board_id
  where boards.owner_user_id <> p_follower_user_id
    and not exists (
      select 1 from public.board_follows existing
      where existing.follower_user_id = p_follower_user_id
        and existing.board_id = candidate.board_id
    )
  order by candidate.board_id
  limit room
  on conflict (follower_user_id, board_id) do nothing;
  get diagnostics added = row_count;

  return added;
end;
$$;

revoke all on function public.community_add_follows(uuid, uuid[], text) from public, anon, authenticated;

-- Going public: every pending requester to this owner who may follow gets
-- the board. A request is then dropped if nothing is left for it (the owner
-- has no by-request board the requester does not follow, and its share-code
-- board, if any, is followed).
create or replace function public.community_grant_board_to_pending_requesters(p_board_id uuid, p_owner_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  requester record;
  granted integer := 0;
begin
  perform public.community_lock_devices(
    array(select devices.id from public.devices devices where devices.board_id = p_board_id)
  );

  for requester in
    select requests.requester_user_id, requests.legacy_board_id
    from public.follow_requests requests
    join public.profiles profiles
      on profiles.user_id = requests.requester_user_id
    where requests.owner_user_id = p_owner_user_id
      and profiles.community_status <> 'suspended'
      and (profiles.community_joined_at is not null or not settings.require_joined_follower)
      and not public.community_blocked_between(requests.requester_user_id, p_owner_user_id)
    order by requests.created_at, requests.requester_user_id
  loop
    granted := granted + public.community_add_follows(requester.requester_user_id, array[p_board_id], 'community');

    if not exists (
         select 1
         from public.community_owner_boards(p_owner_user_id, array['by_request']::public.board_visibility[]) as owned(id)
         where not exists (
           select 1 from public.board_follows follows
           where follows.follower_user_id = requester.requester_user_id
             and follows.board_id = owned.id
         )
       )
       and (
         requester.legacy_board_id is null
         or exists (
           select 1 from public.board_follows follows
           where follows.follower_user_id = requester.requester_user_id
             and follows.board_id = requester.legacy_board_id
         )
       ) then
      delete from public.follow_requests requests
      where requests.requester_user_id = requester.requester_user_id
        and requests.owner_user_id = p_owner_user_id;
    end if;
  end loop;

  return granted;
end;
$$;

revoke all on function public.community_grant_board_to_pending_requesters(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- follow_person
-- ---------------------------------------------------------------------------

create or replace function public.follow_person(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
  my_profile public.profiles;
  target_profile public.profiles;
  target_ok boolean;
  in_cooldown boolean;
  public_board_ids uuid[];
  has_request_board boolean;
  already_following boolean;
  already_requested boolean;
  followed integer := 0;
  requested boolean := false;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if not public.community_take_action(me, 'follow', settings.follow_actions_per_day, interval '1 day') then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  select * into my_profile from public.profiles profiles where profiles.user_id = me;

  if my_profile.community_status = 'suspended'
     or (settings.require_joined_follower and my_profile.community_joined_at is null) then
    return jsonb_build_object('status', 'join_required');
  end if;

  -- Every condition is read before any is acted on, so each 'unavailable'
  -- answer does the same work.
  select * into target_profile from public.profiles profiles where profiles.user_id = p_user_id;

  target_ok := target_profile.user_id is not null
    and target_profile.user_id <> me
    and target_profile.community_joined_at is not null
    and target_profile.community_status <> 'suspended'
    and not public.community_blocked_between(me, p_user_id);

  in_cooldown := exists (
    select 1 from public.follow_declines declines
    where declines.requester_user_id = me
      and declines.owner_user_id = p_user_id
      and declines.declined_at > now() - settings.decline_cooldown
  );

  select coalesce(array_agg(owned.id), '{}'::uuid[])
  into public_board_ids
  from public.community_owner_boards(p_user_id, array['public']::public.board_visibility[]) as owned(id)
  where not exists (
    select 1 from public.board_follows follows
    where follows.follower_user_id = me and follows.board_id = owned.id
  );

  has_request_board := exists (
    select 1
    from public.community_owner_boards(p_user_id, array['by_request']::public.board_visibility[]) as owned(id)
    where not exists (
      select 1 from public.board_follows follows
      where follows.follower_user_id = me and follows.board_id = owned.id
    )
  );

  already_following := exists (
    select 1
    from public.board_follows follows
    join public.boards boards on boards.id = follows.board_id
    where follows.follower_user_id = me
      and boards.owner_user_id = p_user_id
  );

  already_requested := exists (
    select 1 from public.follow_requests requests
    where requests.requester_user_id = me
      and requests.owner_user_id = p_user_id
  );

  if not target_ok then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if coalesce(array_length(public_board_ids, 1), 0) > 0 then
    if (select count(*) from public.board_follows follows where follows.follower_user_id = me)
       + array_length(public_board_ids, 1) > settings.max_following_boards then
      return jsonb_build_object('status', 'following_limit');
    end if;

    perform public.community_lock_devices(
      array(select devices.id from public.devices devices where devices.board_id = any(public_board_ids))
    );
    followed := public.community_add_follows(me, public_board_ids, 'community');
  end if;

  if has_request_board and not in_cooldown then
    if already_requested then
      requested := true;
    elsif (select count(*) from public.follow_requests requests where requests.requester_user_id = me)
          >= settings.max_pending_outgoing_requests then
      if followed = 0 then
        return jsonb_build_object('status', 'request_limit');
      end if;
    else
      insert into public.follow_requests (requester_user_id, owner_user_id)
      values (me, p_user_id)
      on conflict (requester_user_id, owner_user_id) do nothing;
      requested := true;
    end if;
  end if;

  if followed > 0 and requested then
    return jsonb_build_object('status', 'following_and_requested', 'followed_boards', followed);
  elsif requested then
    return jsonb_build_object('status', 'requested');
  elsif followed > 0 or already_following then
    return jsonb_build_object('status', 'following', 'followed_boards', followed);
  end if;

  return jsonb_build_object('status', 'unavailable');
end;
$$;

revoke all on function public.follow_person(uuid) from public, anon;
grant execute on function public.follow_person(uuid) to authenticated;

create or replace function public.cancel_follow_request(p_owner_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  delete from public.follow_requests requests
  where requests.requester_user_id = auth.uid()
    and requests.owner_user_id = p_owner_user_id;

  return jsonb_build_object('status', 'ok');
end;
$$;

revoke all on function public.cancel_follow_request(uuid) from public, anon;
grant execute on function public.cancel_follow_request(uuid) to authenticated;

create or replace function public.unfollow_person(p_owner_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  perform public.community_lock_devices(public.community_devices_of_owners(array[p_owner_user_id]));

  delete from public.board_follows follows
  using public.boards boards
  where boards.id = follows.board_id
    and boards.owner_user_id = p_owner_user_id
    and follows.follower_user_id = auth.uid();
  get diagnostics removed = row_count;

  delete from public.follow_requests requests
  where requests.requester_user_id = auth.uid()
    and requests.owner_user_id = p_owner_user_id;

  return jsonb_build_object('status', 'ok', 'removed_boards', removed);
end;
$$;

revoke all on function public.unfollow_person(uuid) from public, anon;
grant execute on function public.unfollow_person(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Owner side
-- ---------------------------------------------------------------------------

create or replace function public.approve_follow_request(p_requester_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
  request_row public.follow_requests;
  requester_profile public.profiles;
  eligible boolean;
  legacy_board uuid;
  community_board_ids uuid[] := '{}'::uuid[];
  granted integer := 0;
  upgraded integer := 0;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  select * into request_row
  from public.follow_requests requests
  where requests.requester_user_id = p_requester_user_id
    and requests.owner_user_id = me
  for update;

  if not found then
    raise exception 'Follow request not found.';
  end if;

  select * into requester_profile from public.profiles profiles where profiles.user_id = p_requester_user_id;

  if public.community_blocked_between(me, p_requester_user_id)
     or requester_profile.community_status = 'suspended' then
    delete from public.follow_requests requests
    where requests.requester_user_id = p_requester_user_id and requests.owner_user_id = me;
    return jsonb_build_object('status', 'unavailable');
  end if;

  eligible := requester_profile.community_joined_at is not null or not settings.require_joined_follower;

  select boards.id into legacy_board
  from public.boards boards
  where boards.id = request_row.legacy_board_id
    and boards.owner_user_id = me;

  if eligible then
    community_board_ids := array(
      select owned.id
      from public.community_owner_boards(me, array['by_request', 'public']::public.board_visibility[]) as owned(id)
    );
  end if;

  perform public.community_lock_devices(public.community_devices_of_owners(array[me]));

  if legacy_board is not null then
    -- Confirmation review: a requester who already follows the share-code
    -- board through the community becomes a share-code follower (as in
    -- approve_device_view_request), keeping their own flash choice.
    update public.board_follows follows
    set source = 'legacy'
    where follows.follower_user_id = p_requester_user_id
      and follows.board_id = legacy_board
      and follows.source = 'community';
    get diagnostics upgraded = row_count;
    granted := granted + upgraded;

    granted := granted + public.community_add_follows(p_requester_user_id, array[legacy_board], 'legacy');
  end if;

  granted := granted + public.community_add_follows(p_requester_user_id, community_board_ids, 'community');

  delete from public.follow_requests requests
  where requests.requester_user_id = p_requester_user_id
    and requests.owner_user_id = me;

  -- Keep the share-code list of app v1.0.2 in step.
  update public.device_share_requests share_requests
  set status = 'approved',
      approved_by_user_id = me,
      responded_at = now()
  from public.devices devices
  where devices.id = share_requests.device_id
    and share_requests.requester_user_id = p_requester_user_id
    and share_requests.status = 'pending'
    and devices.board_id in (
      select follows.board_id from public.board_follows follows
      where follows.follower_user_id = p_requester_user_id
    )
    and public.is_device_owner(devices.id);

  if granted = 0 and legacy_board is null and not eligible then
    return jsonb_build_object('status', 'unavailable');
  end if;

  return jsonb_build_object('status', 'approved', 'granted_boards', granted);
end;
$$;

revoke all on function public.approve_follow_request(uuid) from public, anon;
grant execute on function public.approve_follow_request(uuid) to authenticated;

create or replace function public.decline_follow_request(p_requester_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  request_row public.follow_requests;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  delete from public.follow_requests requests
  where requests.requester_user_id = p_requester_user_id
    and requests.owner_user_id = me
  returning * into request_row;

  if request_row.requester_user_id is null then
    raise exception 'Follow request not found.';
  end if;

  insert into public.follow_declines (requester_user_id, owner_user_id, declined_at)
  values (p_requester_user_id, me, now())
  on conflict (requester_user_id, owner_user_id) do update set declined_at = excluded.declined_at;

  update public.device_share_requests share_requests
  set status = 'rejected',
      approved_by_user_id = me,
      responded_at = now()
  from public.devices devices
  where devices.id = share_requests.device_id
    and share_requests.requester_user_id = p_requester_user_id
    and share_requests.status = 'pending'
    and public.is_device_owner(devices.id);

  return jsonb_build_object('status', 'ok');
end;
$$;

revoke all on function public.decline_follow_request(uuid) from public, anon;
grant execute on function public.decline_follow_request(uuid) to authenticated;

create or replace function public.remove_follower(p_follower_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  perform public.community_lock_devices(public.community_devices_of_owners(array[auth.uid()]));

  delete from public.board_follows follows
  using public.boards boards
  where boards.id = follows.board_id
    and boards.owner_user_id = auth.uid()
    and follows.follower_user_id = p_follower_user_id;
  get diagnostics removed = row_count;

  return jsonb_build_object('status', 'ok', 'removed_boards', removed);
end;
$$;

revoke all on function public.remove_follower(uuid) from public, anon;
grant execute on function public.remove_follower(uuid) to authenticated;

create or replace function public.set_follow_flash(
  p_board_id uuid,
  p_enabled boolean default null,
  p_transition text default null,
  p_transition_speed text default null,
  p_dwell_seconds integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  next_transition text := nullif(btrim(coalesce(p_transition, '')), '');
  next_speed text := nullif(btrim(coalesce(p_transition_speed, '')), '');
  follow_row public.board_follows;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  -- Finding 9: every change rewrites the viewer row (a Realtime event).
  -- A refused call raises and records nothing.
  if not public.community_take_action(auth.uid(), 'flash_setting', settings.flash_setting_changes_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  if next_transition is not null and not public.community_flash_transition_is_valid(next_transition) then
    raise exception 'Unsupported celebration transition.';
  end if;

  if next_speed is not null and not public.community_flash_speed_is_valid(next_speed) then
    raise exception 'Unsupported celebration speed.';
  end if;

  if p_dwell_seconds is not null and (p_dwell_seconds < 1 or p_dwell_seconds > 60) then
    raise exception 'Celebration dwell seconds must be between 1 and 60.';
  end if;

  update public.board_follows follows
  set
    flash_enabled = coalesce(p_enabled, follows.flash_enabled),
    flash_transition = coalesce(next_transition, follows.flash_transition),
    flash_transition_speed = coalesce(next_speed, follows.flash_transition_speed),
    flash_dwell_seconds = coalesce(p_dwell_seconds, follows.flash_dwell_seconds)
  where follows.follower_user_id = auth.uid()
    and follows.board_id = p_board_id
  returning * into follow_row;

  if follow_row.board_id is null then
    raise exception 'Follow not found.';
  end if;

  return jsonb_build_object(
    'board_id', follow_row.board_id,
    'flash_enabled', follow_row.flash_enabled,
    'flash_transition', follow_row.flash_transition,
    'flash_transition_speed', follow_row.flash_transition_speed,
    'flash_dwell_seconds', follow_row.flash_dwell_seconds
  );
end;
$$;

revoke all on function public.set_follow_flash(uuid, boolean, text, text, integer) from public, anon;
grant execute on function public.set_follow_flash(uuid, boolean, text, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Lists
-- ---------------------------------------------------------------------------

-- People and boards the caller follows, and pending requests (owner only, no
-- board id).
create or replace function public.list_following()
returns table (
  owner_user_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  status text,
  board_id uuid,
  flash_enabled boolean,
  flash_transition text,
  flash_transition_speed text,
  flash_dwell_seconds integer,
  since timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    boards.owner_user_id,
    profiles.username,
    coalesce(profiles.display_name, 'AddOne User'),
    public.community_avatar_url(profiles.user_id, profiles.avatar_url),
    'following'::text,
    follows.board_id,
    follows.flash_enabled,
    follows.flash_transition,
    follows.flash_transition_speed,
    follows.flash_dwell_seconds,
    follows.created_at
  from public.board_follows follows
  join public.boards boards on boards.id = follows.board_id
  left join public.profiles profiles on profiles.user_id = boards.owner_user_id
  where auth.uid() is not null
    and follows.follower_user_id = auth.uid()
  union all
  select
    requests.owner_user_id,
    profiles.username,
    coalesce(profiles.display_name, 'AddOne User'),
    public.community_avatar_url(profiles.user_id, profiles.avatar_url),
    'requested'::text,
    null::uuid,
    null::boolean,
    null::text,
    null::text,
    null::integer,
    requests.created_at
  from public.follow_requests requests
  left join public.profiles profiles on profiles.user_id = requests.owner_user_id
  where auth.uid() is not null
    and requests.requester_user_id = auth.uid()
  order by 11 desc;
$$;

revoke all on function public.list_following() from public, anon;
grant execute on function public.list_following() to authenticated;

create or replace function public.list_my_followers()
returns table (
  follower_user_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  board_id uuid,
  source text,
  since timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    follows.follower_user_id,
    profiles.username,
    coalesce(profiles.display_name, 'AddOne User'),
    public.community_avatar_url(profiles.user_id, profiles.avatar_url),
    follows.board_id,
    follows.source,
    follows.created_at
  from public.board_follows follows
  join public.boards boards on boards.id = follows.board_id
  left join public.profiles profiles on profiles.user_id = follows.follower_user_id
  where auth.uid() is not null
    and boards.owner_user_id = auth.uid()
  order by follows.created_at desc;
$$;

revoke all on function public.list_my_followers() from public, anon;
grant execute on function public.list_my_followers() to authenticated;

create or replace function public.list_incoming_follow_requests()
returns table (
  requester_user_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  legacy_board_id uuid,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    requests.requester_user_id,
    profiles.username,
    coalesce(profiles.display_name, 'AddOne User'),
    public.community_avatar_url(profiles.user_id, profiles.avatar_url),
    requests.legacy_board_id,
    requests.created_at
  from public.follow_requests requests
  left join public.profiles profiles on profiles.user_id = requests.requester_user_id
  where auth.uid() is not null
    and requests.owner_user_id = auth.uid()
    and not public.community_blocked_between(auth.uid(), requests.requester_user_id)
  order by requests.created_at;
$$;

revoke all on function public.list_incoming_follow_requests() from public, anon;
grant execute on function public.list_incoming_follow_requests() to authenticated;

commit;
