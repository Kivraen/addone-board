begin;

-- F1: the simple community (the maintainer, 2026-12-23). Nobody signs up for it.
--
--   * Everyone lists every shown board: the ones I follow first, then the
--     latest active. A board without a lit day in its 21 weeks, or without a
--     report for 21 weeks, is left out (community_settings.everyone_active_within).
--   * Anyone signed in can follow a shown board at once. No handle, no join
--     step and no approval (require_joined_follower is off).
--   * People who had a board before this were told that only people they
--     approve see it, so their boards stay hidden until they answer once:
--     board_choices. After "show", boards they add later are shown too.
--   * Whoever I follow can see my boards, hidden ones too, and can follow me
--     back: list_follower_boards. When I stop following them, they stop seeing
--     my hidden boards. A follow by share code opens nothing: those people
--     were never told.
--
-- Underneath it is the C1 community: a shown board is visibility 'public', a
-- hidden one 'private'. "By request" and the request functions stay for data
-- that exists, and the app no longer offers them.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

alter table public.community_settings
  add column if not exists everyone_active_within interval not null default interval '147 days',
  alter column require_joined_follower set default false;

update public.community_settings set require_joined_follower = false where id;

comment on column public.community_settings.everyone_active_within is
  'Everyone leaves out a board whose last report is older than this (21 weeks, the length of the grid).';

-- ---------------------------------------------------------------------------
-- The one answer: show my boards, or keep them hidden
-- ---------------------------------------------------------------------------

create table if not exists public.board_choices (
  user_id uuid primary key references auth.users (id) on delete cascade,
  shown boolean not null,
  answered_at timestamptz not null default now()
);

comment on table public.board_choices is
  'F1. Whether a person shows their boards to everyone. No row: not asked yet, boards stay hidden. Written by set_my_boards_shown only.';

alter table public.board_choices enable row level security;
revoke all on table public.board_choices from public, anon, authenticated;

-- {answered, shown, boards, needs_name}
create or replace function public.get_my_board_choice()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  my_name text;
  needs_name boolean;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  -- Also asked when the name they have isn't one that can be shown.
  select btrim(profiles.display_name) into my_name from public.profiles profiles where profiles.user_id = me;
  begin
    needs_name := coalesce(my_name, '') in ('', 'AddOne User') or public.community_clean_display_name(my_name) is null;
  exception when sqlstate '22023' then
    needs_name := true;
  end;

  return jsonb_build_object(
    'answered', exists (select 1 from public.board_choices choices where choices.user_id = me),
    'shown', coalesce((select choices.shown from public.board_choices choices where choices.user_id = me), false),
    'boards', (
      select count(*)
      from public.community_owner_boards(me, array['private', 'by_request', 'public']::public.board_visibility[])
    ),
    'needs_name', needs_name
  );
end;
$$;

-- Shows or hides every board of the caller, and remembers the answer for
-- boards added later. Answers {status: ok} or a profile status such as
-- display_name_invalid, handle_unavailable, rate_limited, unavailable.
create or replace function public.set_my_boards_shown(p_shown boolean, p_display_name text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  profile_row public.profiles;
  answer jsonb;
  target uuid;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if p_shown is null then
    raise exception 'An answer is required.';
  end if;

  if p_shown then
    select * into profile_row from public.profiles profiles where profiles.user_id = me;

    if profile_row.community_status = 'suspended' then
      return jsonb_build_object('status', 'unavailable');
    end if;

    -- The page of a person needs an address. People don't choose or see it:
    -- a username they already have, or a random one if it isn't allowed.
    if profile_row.community_joined_at is null then
      answer := public.community_apply_profile(
        me,
        case
          when public.community_handle_problem(me, profile_row.username) is null then profile_row.username
          else 'a' || left(replace(gen_random_uuid()::text, '-', ''), 12)
        end,
        p_display_name,
        true
      );
      if answer ->> 'status' <> 'ok' then
        return answer;
      end if;
    end if;
  end if;

  insert into public.board_choices (user_id, shown)
  values (me, p_shown)
  on conflict (user_id) do update set shown = excluded.shown, answered_at = now();

  -- Devices first, in id order, as every function that changes grants does.
  perform public.community_lock_devices(public.community_devices_of_owners(array[me]));

  for target in
    select boards.id from public.boards boards
    where boards.owner_user_id = me
      -- Hiding includes removed boards: one brought back later stays hidden.
      and (boards.archived_at is null or not p_shown)
      and (boards.visibility = 'public') is distinct from p_shown
    order by boards.id
  loop
    update public.boards boards
    set visibility = case when p_shown then 'public' else 'private' end::public.board_visibility,
        last_activity_at = case
          when p_shown then date_trunc('hour', least(coalesce(
            (select max(devices.last_snapshot_at) from public.devices devices where devices.board_id = target),
            boards.last_activity_at
          ), now()), 'UTC')
          else boards.last_activity_at
        end
    where boards.id = target;
  end loop;

  return jsonb_build_object('status', 'ok');
end;
$$;

-- A board added after "show" is shown from the start.
create or replace function public.board_follows_owner_choice()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1
    from public.board_choices choices
    join public.profiles profiles on profiles.user_id = choices.user_id
    where choices.user_id = new.owner_user_id
      and choices.shown
      and profiles.community_joined_at is not null
      and profiles.community_status <> 'suspended'
  ) then
    new.visibility := 'public';
  end if;
  return new;
end;
$$;

drop trigger if exists board_follows_owner_choice on public.boards;
create trigger board_follows_owner_choice
before insert on public.boards
for each row execute function public.board_follows_owner_choice();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Follows in this app, not by share code: only they show the follower's hidden
-- boards to the person they follow.
create or replace function public.community_follows_person(p_follower uuid, p_person uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.board_follows follows
    join public.boards boards on boards.id = follows.board_id
    where follows.follower_user_id = p_follower
      and boards.owner_user_id = p_person
      and follows.source = 'community'
  )
  and not public.community_blocked_between(p_follower, p_person);
$$;

create or replace function public.board_has_lit_day(p_board_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(bool_or(rows.board_days::text like '%true%'), false)
  from public.community_board_card_rows(array[p_board_id]) rows;
$$;

-- ---------------------------------------------------------------------------
-- Board cards (20261216109000): with the goal the board reports
-- ---------------------------------------------------------------------------

create or replace function public.community_board_card_rows(p_board_ids uuid[])
 RETURNS TABLE(board_id uuid, owner_user_id uuid, habit_name text, weekly_target integer, palette_preset text, palette_custom jsonb, board_days jsonb, current_week_start date, today_row integer, last_activity_at timestamp with time zone, recipe_id text, day_log jsonb, anchor_date date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    boards.id,
    boards.owner_user_id,
    coalesce(eras.habit_name, carrier.name),
    -- The goal the board itself reports. The era keeps the one set in the app,
    -- which is only a default when the goal was set on the board.
    coalesce(nullif(carrier.weekly_target, 0), eras.weekly_target)::integer,
    carrier.palette_preset,
    coalesce(carrier.palette_custom, '{}'::jsonb),
    snapshot.board_days,
    snapshot.current_week_start,
    snapshot.today_row,
    boards.last_activity_at,
    -- Board modes: what the board draws (its confirmed recipe, its day log
    -- and its anchor), nothing else of its settings.
    coalesce(carrier.recipe_id, 'weekly_goal'),
    snapshot.day_log,
    case
      when (snapshot.settings ->> 'anchor_date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (snapshot.settings ->> 'anchor_date')::date
    end
  from public.boards boards
  join lateral (
    select devices.*
    from public.devices devices
    where devices.board_id = boards.id
    order by coalesce(devices.last_snapshot_at, devices.last_seen_at) desc nulls last, devices.id
    limit 1
  ) carrier on true
  left join public.board_habit_eras eras
    on eras.board_id = boards.id
   and eras.history_era = coalesce(boards.active_history_era, 1)
  left join lateral (
    select snapshots.board_days, snapshots.current_week_start, snapshots.today_row, snapshots.day_log, snapshots.settings
    from public.device_runtime_snapshots snapshots
    where snapshots.device_id = carrier.id
      and greatest(snapshots.created_at, coalesce(snapshots.generated_at, snapshots.created_at))
          >= coalesce(greatest(carrier.last_factory_reset_at, boards.history_era_started_at), '-infinity'::timestamptz)
    order by snapshots.revision desc, snapshots.created_at desc
    limit 1
  ) snapshot on true
  where boards.id = any(coalesce(p_board_ids, '{}'::uuid[]))
    and boards.archived_at is null;
$function$;

-- ---------------------------------------------------------------------------
-- Everyone (20261216109000): followed first, only boards with something on them
-- ---------------------------------------------------------------------------

create or replace function public.list_community_boards(p_before_activity timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_board_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(board_id uuid, owner_user_id uuid, handle text, display_name text, avatar_url text, habit_name text, weekly_target integer, palette_preset text, palette_custom jsonb, board_days jsonb, current_week_start date, today_row integer, last_activity_at timestamp with time zone, is_following boolean, recipe_id text, day_log jsonb, anchor_date date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  -- Second review, original 4: an expired automatic hide lifts here too.
  perform public.lift_expired_community_hides();

  if not public.community_take_action(me, 'everyone_page', settings.everyone_pages_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  return query
  with followed as (
    -- The people I follow come first, all of them, on the first page only.
    select boards.id
    from public.boards boards
    join public.board_follows mine
      on mine.board_id = boards.id
     and mine.follower_user_id = me
    join public.profiles owners_profiles
      on owners_profiles.user_id = boards.owner_user_id
    where boards.visibility = 'public'
      and boards.archived_at is null
      and boards.last_activity_at >= now() - settings.everyone_active_within
      and owners_profiles.community_joined_at is not null
      and owners_profiles.community_status = 'active'
      and owners_profiles.username is not null
      and not public.community_blocked_between(me, boards.owner_user_id)
      and exists (
        select 1
        from public.devices devices
        join public.device_memberships owners
          on owners.device_id = devices.id
         and owners.role = 'owner'
         and owners.status = 'approved'
         and owners.user_id = boards.owner_user_id
        where devices.board_id = boards.id
      )
      and p_before_activity is null
      and public.board_has_lit_day(boards.id)
  ),
  page as (
    select boards.id
    from public.boards boards
    join public.profiles owners_profiles
      on owners_profiles.user_id = boards.owner_user_id
    where boards.visibility = 'public'
      and boards.archived_at is null
      and boards.last_activity_at >= now() - settings.everyone_active_within
      and owners_profiles.community_joined_at is not null
      and owners_profiles.community_status = 'active'
      and owners_profiles.username is not null
      and not public.community_blocked_between(me, boards.owner_user_id)
      and exists (
        select 1
        from public.devices devices
        join public.device_memberships owners
          on owners.device_id = devices.id
         and owners.role = 'owner'
         and owners.status = 'approved'
         and owners.user_id = boards.owner_user_id
        where devices.board_id = boards.id
      )
      -- Keyset on the index; a null cursor starts at the newest.
      and (boards.last_activity_at, boards.id) < (
        coalesce(p_before_activity, 'infinity'::timestamptz),
        coalesce(p_before_board_id, '00000000-0000-0000-0000-000000000000'::uuid)
      )
      and not exists (
        select 1 from public.board_follows mine
        where mine.follower_user_id = me and mine.board_id = boards.id
      )
      and public.board_has_lit_day(boards.id)
    order by boards.last_activity_at desc, boards.id desc
    limit settings.everyone_page_size
  )
  select
    rows.board_id,
    rows.owner_user_id,
    profiles.username,
    profiles.display_name,
    public.community_avatar_url(profiles.user_id, profiles.avatar_url, true),
    rows.habit_name,
    rows.weekly_target,
    rows.palette_preset,
    rows.palette_custom,
    rows.board_days,
    rows.current_week_start,
    rows.today_row,
    rows.last_activity_at,
    exists (
      select 1 from public.board_follows follows
      where follows.follower_user_id = me and follows.board_id = rows.board_id
    ),
    rows.recipe_id,
    rows.day_log,
    rows.anchor_date
  from public.community_public_board_rows(array(select followed.id from followed union all select page.id from page)) rows
  join public.profiles profiles
    on profiles.user_id = rows.owner_user_id
  order by
    exists (select 1 from followed where followed.id = rows.board_id) desc,
    rows.last_activity_at desc,
    rows.board_id desc;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Search: find someone's shown boards by their name or habit
-- ---------------------------------------------------------------------------

-- Also boards Everyone leaves out (empty, or quiet for long): whoever looks for
-- a friend should find them. Hidden boards are never found.
create or replace function public.search_community_boards(p_query text)
returns table (
  board_id uuid,
  owner_user_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  habit_name text,
  weekly_target integer,
  palette_preset text,
  palette_custom jsonb,
  board_days jsonb,
  current_week_start date,
  today_row integer,
  last_activity_at timestamptz,
  is_following boolean,
  recipe_id text,
  day_log jsonb,
  anchor_date date
)
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
  wanted text := btrim(regexp_replace(public.community_name_fold(p_query), '\s+', ' ', 'g'));
  pattern text;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if char_length(wanted) < 2 or char_length(wanted) > 40 then
    return;
  end if;

  perform public.lift_expired_community_hides();

  if not public.community_take_action(me, 'search', settings.search_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  -- LIKE wildcards in the query are escaped, never interpreted.
  pattern := '%' || replace(replace(replace(wanted, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
  with found as (
    select boards.id, public.community_name_fold(owners.display_name) like pattern as by_name
    from public.boards boards
    join public.profiles owners on owners.user_id = boards.owner_user_id
    left join public.board_habit_eras eras
      on eras.board_id = boards.id
     and eras.history_era = coalesce(boards.active_history_era, 1)
    where boards.visibility = 'public'
      and boards.archived_at is null
      and owners.community_joined_at is not null
      and owners.community_status = 'active'
      and owners.username is not null
      and (
        public.community_name_fold(owners.display_name) like pattern
        or public.community_name_fold(eras.habit_name) like pattern
      )
      and not public.community_blocked_between(me, boards.owner_user_id)
      and exists (
        select 1
        from public.devices devices
        join public.device_memberships members
          on members.device_id = devices.id
         and members.role = 'owner'
         and members.status = 'approved'
         and members.user_id = boards.owner_user_id
        where devices.board_id = boards.id
      )
    order by 2 desc, boards.last_activity_at desc, boards.id
    limit settings.everyone_page_size
  )
  select
    rows.board_id,
    rows.owner_user_id,
    profiles.username,
    profiles.display_name,
    public.community_avatar_url(profiles.user_id, profiles.avatar_url, true),
    rows.habit_name,
    rows.weekly_target,
    rows.palette_preset,
    rows.palette_custom,
    rows.board_days,
    rows.current_week_start,
    rows.today_row,
    rows.last_activity_at,
    exists (
      select 1 from public.board_follows follows
      where follows.follower_user_id = me and follows.board_id = rows.board_id
    ),
    rows.recipe_id,
    rows.day_log,
    rows.anchor_date
  from public.community_public_board_rows(array(select found.id from found)) rows
  join found on found.id = rows.board_id
  join public.profiles profiles on profiles.user_id = rows.owner_user_id
  order by found.by_name desc, rows.last_activity_at desc, rows.board_id;
end;
$$;

-- The search by person (20261215107000): no longer finds someone whose boards
-- are all hidden.
create or replace function public.search_community(p_query text)
 RETURNS TABLE(user_id uuid, handle text, display_name text, avatar_url text, has_public_boards boolean, has_request_boards boolean, relation text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
  cleaned text := lower(btrim(regexp_replace(coalesce(p_query, ''), '^\s*@', '')));
  pattern text;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  -- Second review, original 4: an expired automatic hide lifts here too.
  perform public.lift_expired_community_hides();

  if char_length(cleaned) < 2 or char_length(cleaned) > 40 then
    return;
  end if;

  if not public.community_take_action(me, 'search', settings.search_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  -- The query is data: LIKE wildcards in it are escaped, never interpreted.
  pattern := replace(replace(replace(cleaned, '\', '\\'), '%', '\%'), '_', '\_');

  return query
  select
    profiles.user_id,
    profiles.username,
    profiles.display_name,
    public.community_avatar_url(profiles.user_id, profiles.avatar_url, true),
    exists (select 1 from public.community_owner_boards(profiles.user_id, array['public']::public.board_visibility[])),
    exists (select 1 from public.community_owner_boards(profiles.user_id, array['by_request']::public.board_visibility[])),
    case
      when exists (
        select 1 from public.board_follows follows
        join public.boards boards on boards.id = follows.board_id
        where follows.follower_user_id = me and boards.owner_user_id = profiles.user_id
      ) then 'following'
      when exists (
        select 1 from public.follow_requests requests
        where requests.requester_user_id = me and requests.owner_user_id = profiles.user_id
      ) then 'requested'
      else 'none'
    end
  from public.profiles profiles
  where profiles.community_joined_at is not null
    and profiles.community_status = 'active'
    and profiles.username is not null
    -- Hidden again: no longer found.
    and exists (
      select 1 from public.community_owner_boards(profiles.user_id, array['public', 'by_request']::public.board_visibility[])
    )
    and (
      lower(profiles.username) like pattern || '%'
      or lower(profiles.display_name) like '%' || pattern || '%'
    )
    and not public.community_blocked_between(me, profiles.user_id)
  order by
    (lower(profiles.username) = cleaned) desc,
    (lower(profiles.username) like pattern || '%') desc,
    profiles.username
  limit settings.search_page_size;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Follow (20261215104000): also back to a follower whose board is hidden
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
  follows_me boolean;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if not public.community_take_action(me, 'follow', settings.follow_actions_per_day, interval '1 day') then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- Before anything is read: a block or an unfollow at the same moment waits
  -- for this, or this for it.
  perform public.community_lock_devices(public.community_devices_of_owners(array_remove(array[me, p_user_id], null)));

  select * into my_profile from public.profiles profiles where profiles.user_id = me;

  if my_profile.community_status = 'suspended'
     or (settings.require_joined_follower and my_profile.community_joined_at is null) then
    return jsonb_build_object('status', 'join_required');
  end if;

  -- The person followed sees my name in their list.
  if btrim(my_profile.display_name) is distinct from 'AddOne User' then
    begin
      perform public.community_clean_display_name(my_profile.display_name);
    exception when sqlstate '22023' then
      return jsonb_build_object('status', 'name_not_allowed');
    end;
  end if;

  -- Every condition is read before any is acted on, so each 'unavailable'
  -- answer does the same work.
  select * into target_profile from public.profiles profiles where profiles.user_id = p_user_id;

  -- Someone who follows me shows me their boards, hidden ones too, so I can
  -- follow them back without anything else from them.
  follows_me := public.community_follows_person(p_user_id, me);

  target_ok := target_profile.user_id is not null
    and target_profile.user_id <> me
    and (target_profile.community_joined_at is not null or follows_me)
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
  from public.community_owner_boards(
    p_user_id,
    case when follows_me
      then array['public', 'by_request', 'private']::public.board_visibility[]
      else array['public']::public.board_visibility[]
    end
  ) as owned(id)
  where not exists (
    select 1 from public.board_follows follows
    where follows.follower_user_id = me and follows.board_id = owned.id
  );

  has_request_board := not follows_me and exists (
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

-- ---------------------------------------------------------------------------
-- The boards of the people who follow me
-- ---------------------------------------------------------------------------

alter table public.community_actions drop constraint if exists community_actions_action_check;
alter table public.community_actions add constraint community_actions_action_check
  check (action in ('search', 'everyone_page', 'follow', 'report', 'handle', 'flash_setting', 'following_boards', 'follower_boards'));

-- Card data only, as list_following_boards. Counted on its own against
-- following_board_reads_per_hour; past it raises rate_limited (54000).
create or replace function public.list_follower_boards()
returns table (
  board_id uuid,
  owner_user_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  habit_name text,
  weekly_target integer,
  palette_preset text,
  palette_custom jsonb,
  board_days jsonb,
  current_week_start date,
  today_row integer,
  last_activity_at timestamptz,
  is_following boolean,
  recipe_id text,
  day_log jsonb,
  anchor_date date
)
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if not public.community_take_action(me, 'follower_boards', settings.following_board_reads_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  return query
  with followers as (
    select follows.follower_user_id as user_id, bool_or(follows.source = 'community') as shows_hidden
    from public.board_follows follows
    join public.boards mine on mine.id = follows.board_id
    join public.profiles profiles on profiles.user_id = follows.follower_user_id
    where mine.owner_user_id = me
      and profiles.community_status <> 'suspended'
      and not public.community_blocked_between(me, follows.follower_user_id)
    group by follows.follower_user_id
  ),
  shown as (
    select array(
      select owned.id
      from followers
      cross join lateral public.community_owner_boards(
        followers.user_id, array['private', 'by_request', 'public']::public.board_visibility[]
      ) as owned(id)
      join public.boards boards on boards.id = owned.id
      where followers.shows_hidden
         or boards.visibility = 'public'
         or exists (
           select 1 from public.board_follows mine
           where mine.follower_user_id = me and mine.board_id = owned.id
         )
    ) as ids
  )
  select
    rows.board_id,
    rows.owner_user_id,
    profiles.username,
    coalesce(profiles.display_name, 'AddOne User'),
    public.community_avatar_url(profiles.user_id, profiles.avatar_url),
    rows.habit_name,
    rows.weekly_target,
    rows.palette_preset,
    rows.palette_custom,
    rows.board_days,
    rows.current_week_start,
    rows.today_row,
    rows.last_activity_at,
    exists (
      select 1 from public.board_follows mine
      where mine.follower_user_id = me and mine.board_id = rows.board_id
    ),
    rows.recipe_id,
    rows.day_log,
    rows.anchor_date
  from shown
  cross join lateral public.community_board_card_rows(shown.ids) rows
  left join public.profiles profiles on profiles.user_id = rows.owner_user_id
  order by rows.last_activity_at desc, rows.board_id;
end;
$$;

-- My hidden board was open to them only because I followed them. Follows by
-- share code were approved by hand and stay.
create or replace function public.follow_ended_hides_boards()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  person uuid;
begin
  select boards.owner_user_id into person from public.boards boards where boards.id = old.board_id;

  if person is null or exists (
    select 1
    from public.board_follows follows
    join public.boards boards on boards.id = follows.board_id
    where follows.follower_user_id = old.follower_user_id
      and boards.owner_user_id = person
  ) then
    return null;
  end if;

  delete from public.board_follows follows
  using public.boards boards
  where boards.id = follows.board_id
    and boards.owner_user_id = old.follower_user_id
    and boards.visibility = 'private'
    and follows.follower_user_id = person
    and follows.source = 'community';

  return null;
end;
$$;

drop trigger if exists follow_ended_hides_boards on public.board_follows;
create trigger follow_ended_hides_boards
after delete on public.board_follows
for each row execute function public.follow_ended_hides_boards();

-- ---------------------------------------------------------------------------
-- Following is per board underneath: a board added or shown later follows along
-- ---------------------------------------------------------------------------

create or replace function public.board_reaches_followers()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  follower uuid;
begin
  if tg_op = 'UPDATE' and new.visibility is not distinct from old.visibility then
    return null;
  end if;

  for follower in
    select distinct follows.follower_user_id
    from public.board_follows follows
    join public.boards boards on boards.id = follows.board_id
    where boards.owner_user_id = new.owner_user_id
      and follows.source = 'community'
      and not public.community_blocked_between(follows.follower_user_id, new.owner_user_id)
      -- A hidden board only reaches the people its owner follows.
      and (new.visibility = 'public' or public.community_follows_person(new.owner_user_id, follows.follower_user_id))
    order by follows.follower_user_id
  loop
    perform public.community_add_follows(follower, array[new.id], 'community');
  end loop;

  return null;
end;
$$;

drop trigger if exists board_reaches_followers on public.boards;
create trigger board_reaches_followers
after insert or update of visibility on public.boards
for each row execute function public.board_reaches_followers();

-- ---------------------------------------------------------------------------
-- The page of a person (20261215107000): also of someone I follow or who
-- follows me, before they answered. It lists only their shown boards.
-- ---------------------------------------------------------------------------

create or replace function public.community_person_listable(p_viewer uuid, p_person uuid, p_allow_hidden boolean)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles profiles
    where profiles.user_id = p_person
      and profiles.username is not null
      and (
        profiles.community_status = 'active'
        or (p_allow_hidden and profiles.community_status = 'hidden')
      )
      and (
        profiles.community_joined_at is not null
        or exists (
          select 1
          from public.board_follows follows
          join public.boards boards on boards.id = follows.board_id
          where (follows.follower_user_id = p_viewer and boards.owner_user_id = p_person)
             or (follows.follower_user_id = p_person and boards.owner_user_id = p_viewer)
        )
      )
  )
  and not public.community_blocked_between(p_viewer, p_person);
$$;

-- ---------------------------------------------------------------------------
-- Who may call what, and the community switch (20261222100100)
-- ---------------------------------------------------------------------------

revoke all on function public.get_my_board_choice() from public, anon, authenticated;
revoke all on function public.set_my_boards_shown(boolean, text) from public, anon, authenticated;
revoke all on function public.list_follower_boards() from public, anon, authenticated;
revoke all on function public.search_community_boards(text) from public, anon, authenticated;
revoke all on function public.community_follows_person(uuid, uuid) from public, anon, authenticated;
revoke all on function public.board_has_lit_day(uuid) from public, anon, authenticated;
revoke all on function public.board_follows_owner_choice() from public, anon, authenticated;
revoke all on function public.follow_ended_hides_boards() from public, anon, authenticated;
revoke all on function public.board_reaches_followers() from public, anon, authenticated;

create or replace function public.community_switch_functions()
returns setof text
language sql
immutable
set search_path = public
as $$
  select unnest(array[
    'join_community',
    'update_community_profile',
    'set_board_visibility',
    'follow_person',
    'approve_follow_request',
    'set_follow_flash',
    'list_following',
    'list_following_boards',
    'list_my_followers',
    'list_incoming_follow_requests',
    'list_community_boards',
    'search_community',
    'get_community_person',
    'get_my_board_choice',
    'set_my_boards_shown',
    'list_follower_boards',
    'search_community_boards'
  ]);
$$;

revoke all on function public.community_switch_functions() from public, anon, authenticated;

-- Grants the functions above only while the community is on.
select public.apply_community_switch();

commit;
