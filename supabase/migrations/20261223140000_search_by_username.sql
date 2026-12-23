-- Search in People also finds someone by @username (the maintainer, 2026-12-23): two
-- people can share a name, a username is one person's alone. An exact username
-- comes first, then names and usernames, then habits. Same columns, limits and
-- rules about hidden boards, blocks and suspended people as before, so older
-- apps keep working. This is the function of 20261222200000 with the word filter
-- of 20261222201000 in it. create or replace keeps the grants of the community switch.
--
-- Way back: search_community_boards from 20261222200000, then its change from
-- 20261222201000 again.

begin;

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
  -- "@name" looks for a username only.
  only_handle boolean := btrim(coalesce(p_query, '')) like '@%';
  wanted text := btrim(regexp_replace(public.community_name_fold(ltrim(btrim(p_query), '@')), '\s+', ' ', 'g'));
  wanted_handle text := lower(ltrim(btrim(p_query), '@'));
  pattern text;
  handle_pattern text;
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
  -- From the start of a username: the automatic ones are random letters and
  -- digits, which would match many short searches in the middle.
  handle_pattern := replace(replace(replace(wanted_handle, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
  with found as (
    select
      boards.id,
      case
        when lower(owners.username) = wanted_handle then 0
        when lower(owners.username) like handle_pattern then 1
        when public.community_name_fold(owners.display_name) like pattern then 1
        else 2
      end as place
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
        lower(owners.username) like handle_pattern
        or (not only_handle and public.community_name_fold(owners.display_name) like pattern)
        or (
          not only_handle
          and public.community_name_fold(eras.habit_name) like pattern
          and public.community_text_allowed(eras.habit_name)
        )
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
    order by 2, boards.last_activity_at desc, boards.id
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
  order by found.place, rows.last_activity_at desc, rows.board_id;
end;
$$;

commit;
