begin;

-- Better to stop and be run again than to hold up the app.
set local lock_timeout = '5s';

-- Follow a whole person, or only some of their boards.
--
-- A follow was always one row for each board, and a board added later joined by
-- itself. Now someone can pick boards: `chosen` marks those follows, and later
-- boards of that person stay out. Every follow made so far is for the person
-- (chosen = false), and so is every one made with follow_person: installed apps
-- work as before, with "Follow" and "Unfollow" for all boards.
--
-- list_following_boards also says when the last check-in was, as Everyone does
-- since 20261230110000: Following is sorted by it, not by the last report.
--
-- Changes no rows when applied.
--
-- Way back: run board_reaches_followers from 20261222200000 again and take
-- follow_boards out of community_switch_functions. Boards picked until then
-- stay followed, and the person's next board joins them. The new columns of the
-- lists can stay: apps that don't know them skip them.

alter table public.board_follows
  add column chosen boolean not null default false;

comment on column public.board_follows.chosen is
  'The follower picked this board, not the person: later boards of the owner do not join. Written by follow_boards and follow_person.';

-- follow_person (20261222200000) with the boards that may be added. Every
-- condition, limit and answer stays in one place. A board that is hidden from
-- the caller is left out like one that doesn't exist.
do $$
declare
  body text := pg_get_functiondef('public.follow_person(uuid)'::regprocedure);
  change text[];
begin
  foreach change slice 1 in array array[
    ['public.follow_person(p_user_id uuid)', 'public.community_follow(p_user_id uuid, p_only uuid[])'],
    [
      E'  );\n\n  has_request_board := not follows_me and exists (',
      E'  )\n  and (p_only is null or owned.id = any (p_only));\n\n  has_request_board := p_only is null and not follows_me and exists ('
    ]
  ] loop
    if (length(body) - length(replace(body, change[1], ''))) / length(change[1]) <> 1 then
      raise exception 'follow_person is not the version this migration changes.';
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  execute body;
end;
$$;

revoke all on function public.community_follow(uuid, uuid[]) from public, anon, authenticated;

-- Taken before the follows of a person's boards are chosen, until the end of the
-- transaction: two choices, or a choice and a new board of theirs
-- (board_reaches_followers), go one after the other. Devices first, as
-- everywhere: whoever adds or shows a board has its device when it gets here.
-- A lock of its own, because the follows themselves are also changed by calls
-- that take the device after them, such as set_follow_flash.
create function public.community_hold_choice(p_owner_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('addone.follow-choice.' || p_owner_user_id::text, 0));
end;
$$;

revoke all on function public.community_hold_choice(uuid) from public, anon, authenticated;

-- The whole person: every board, and the ones that come later.
create or replace function public.follow_person(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  answer jsonb;
begin
  if auth.uid() is not null and p_user_id is not null then
    perform public.community_lock_devices(public.community_devices_of_owners(array[auth.uid(), p_user_id]));
    perform public.community_hold_choice(p_user_id);
  end if;

  answer := public.community_follow(p_user_id, null);
  if answer ->> 'status' in ('following', 'following_and_requested') then
    update public.board_follows follows
    set chosen = false
    from public.boards boards
    where boards.id = follows.board_id
      and boards.owner_user_id = p_user_id
      and follows.follower_user_id = auth.uid()
      and follows.chosen;
  end if;

  return answer;
end;
$$;

-- Only these boards of a person: adds the missing ones and ends the others.
create function public.follow_boards(p_user_id uuid, p_board_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  wanted_ids uuid[] := array_remove(p_board_ids, null);
  answer jsonb;
  kept integer;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if p_user_id is null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  -- None at all is unfollow_person.
  if coalesce(cardinality(wanted_ids), 0) not between 1 and 50 then
    raise exception 'Choose 1 to 50 boards.';
  end if;

  -- Before looking at what is there: of two choices at once the later one counts.
  perform public.community_lock_devices(public.community_devices_of_owners(array[me, p_user_id]));
  perform public.community_hold_choice(p_user_id);

  -- Only for new ones: taking boards away always works, as unfollow_person does.
  if exists (
    select 1
    from unnest(wanted_ids) as wanted (id)
    where not exists (
      select 1 from public.board_follows follows
      where follows.follower_user_id = me and follows.board_id = wanted.id
    )
  ) then
    answer := public.community_follow(p_user_id, wanted_ids);
    if answer ->> 'status' <> 'following' then
      return answer;
    end if;
  end if;

  select count(*) into kept
  from public.board_follows follows
  join public.boards boards on boards.id = follows.board_id
  where follows.follower_user_id = me
    and boards.owner_user_id = p_user_id
    and follows.board_id = any (wanted_ids);

  -- None of them can be followed: what was there stays.
  if kept = 0 then
    return jsonb_build_object('status', 'unavailable');
  end if;

  delete from public.board_follows follows
  using public.boards boards
  where boards.id = follows.board_id
    and boards.owner_user_id = p_user_id
    and follows.follower_user_id = me
    and follows.board_id <> all (wanted_ids);

  update public.board_follows follows
  set chosen = true
  from public.boards boards
  where boards.id = follows.board_id
    and boards.owner_user_id = p_user_id
    and follows.follower_user_id = me
    and not follows.chosen;

  return jsonb_build_object('status', 'following', 'followed_boards', kept);
end;
$$;

revoke all on function public.follow_boards(uuid, uuid[]) from public, anon, authenticated;

-- 20261222200000, now without the followers who picked boards.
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

  -- Somebody can be choosing at this moment (follow_person, follow_boards): what
  -- they chose is seen below, or they wait and see this board.
  perform public.community_hold_choice(new.owner_user_id);

  for follower in
    select follows.follower_user_id
    from public.board_follows follows
    join public.boards boards on boards.id = follows.board_id
    where boards.owner_user_id = new.owner_user_id
      and not public.community_blocked_between(follows.follower_user_id, new.owner_user_id)
      -- A hidden board only reaches the people its owner follows.
      and (new.visibility = 'public' or public.community_follows_person(new.owner_user_id, follows.follower_user_id))
    group by follows.follower_user_id
    having bool_or(follows.source = 'community') and not bool_or(follows.chosen)
    order by follows.follower_user_id
  loop
    perform public.community_add_follows(follower, array[new.id], 'community');
  end loop;

  return null;
end;
$$;

-- Both change follows and only then, through the grants, take the board's
-- device. follow_boards and set_board_visibility go the other way round, so two
-- of them at the same moment could end in an error. Now everyone takes the
-- device first.
do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    [
      'public.set_follow_flash(uuid, boolean, text, text, integer)',
      E'  update public.board_follows follows\n',
      E'  perform public.community_lock_devices(array(\n    select devices.id\n    from public.devices devices\n    join public.board_follows mine on mine.board_id = devices.board_id\n    where mine.follower_user_id = auth.uid() and mine.board_id = p_board_id\n  ));\n\n'
    ],
    [
      'public.remove_all_board_followers(uuid)',
      E'  delete from public.board_follows follows\n',
      E'  perform public.community_lock_devices(array[p_device_id]);\n\n'
    ]
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if (length(body) - length(replace(body, change[2], ''))) / length(change[2]) <> 1 then
      raise exception '% is not the version this migration changes.', change[1];
    end if;
    execute replace(body, change[2], change[3] || change[2]);
  end loop;
end;
$$;

-- 20261215104000. New in both lists: whether later boards stay out, for the app
-- to say so, and in the first one where a follow comes from: only a follow made
-- in the app shows them my hidden boards. Installed apps don't use it.
drop function public.list_following();
create function public.list_following()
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
  since timestamptz,
  only_these boolean,
  source text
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
    follows.created_at,
    -- A follow by share code alone has always been for its one board.
    bool_or(follows.chosen) over of_person or not bool_or(follows.source = 'community') over of_person,
    follows.source
  from public.board_follows follows
  join public.boards boards on boards.id = follows.board_id
  left join public.profiles profiles on profiles.user_id = boards.owner_user_id
  where auth.uid() is not null
    and follows.follower_user_id = auth.uid()
  window of_person as (partition by boards.owner_user_id)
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
    requests.created_at,
    false,
    null::text
  from public.follow_requests requests
  left join public.profiles profiles on profiles.user_id = requests.owner_user_id
  where auth.uid() is not null
    and requests.requester_user_id = auth.uid()
  order by 11 desc;
$$;

drop function public.list_my_followers();
create function public.list_my_followers()
returns table (
  follower_user_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  board_id uuid,
  source text,
  since timestamptz,
  only_these boolean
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
    follows.created_at,
    bool_or(follows.chosen) over of_person or not bool_or(follows.source = 'community') over of_person
  from public.board_follows follows
  join public.boards boards on boards.id = follows.board_id
  left join public.profiles profiles on profiles.user_id = follows.follower_user_id
  where auth.uid() is not null
    and boards.owner_user_id = auth.uid()
  window of_person as (partition by follows.follower_user_id)
  order by follows.created_at desc;
$$;

revoke all on function public.list_following(), public.list_my_followers() from public, anon, authenticated;

-- The hour of the last check-in, as list_community_boards has it. A function
-- can't get another column in place; apply_community_switch below grants it.
do $$
declare
  body text := pg_get_functiondef('public.list_following_boards()'::regprocedure);
  change text[];
begin
  foreach change slice 1 in array array[
    ['since timestamp with time zone)', 'since timestamp with time zone, last_check_in_at timestamp with time zone)'],
    [E'    granted.created_at\n', E'    granted.created_at,\n    (select followed.last_check_in_at from public.boards followed where followed.id = rows.board_id)\n']
  ] loop
    if (length(body) - length(replace(body, change[1], ''))) / length(change[1]) <> 1 then
      raise exception 'list_following_boards is not the version this migration changes.';
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  execute format('drop function %s', 'public.list_following_boards()'::regprocedure);
  execute body;
end;
$$;
revoke all on function public.list_following_boards() from public, anon, authenticated;

-- Part of People, and goes with it.
do $$
declare
  body text := pg_get_functiondef('public.community_switch_functions()'::regprocedure);
  entry constant text := $name$'follow_person'$name$;
begin
  if (length(body) - length(replace(body, entry, ''))) / length(entry) <> 1 then
    raise exception 'community_switch_functions is not the version this migration changes.';
  end if;
  execute replace(body, entry, entry || $name$, 'follow_boards'$name$);
end;
$$;
select public.apply_community_switch();

commit;
