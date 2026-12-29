begin;
set local lock_timeout = '5s';

-- Nudges. The rules are in Docs/AddOne_V1_Canonical_Spec.md, "Nudges".
--
-- Two people follow each other, and one of them can finish the week only with
-- today: the other can nudge them, once a day for each board, with a message
-- of their own. Today's light on the board blinks in the friend's color, the
-- phone tells who nudged, and Home shows the message until today is done.
--
-- A board with settings.art_caps 2 or more does the blinking itself
-- (apply_board_art with "nudge"): until a press, which only stops it, until the
-- day is done, or until the board's next day. Others show nothing.
--
-- Off until notification_settings.nudges is set. Way back: set it to false.
-- Then nobody can send one, nothing blinks and no message goes out, but for the
-- people in nudge_trial.

alter table public.notification_settings add column nudges boolean not null default false;
-- People who try nudges among themselves, also while they are off for everyone:
-- on any day that isn't done, from 8:00.
alter table public.notification_settings add column nudge_trial uuid[] not null default '{}';

create table public.nudges (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references auth.users (id) on delete cascade,
  to_user_id uuid not null references auth.users (id) on delete cascade,
  board_id uuid not null references public.boards (id) on delete cascade,
  -- A new habit on the same board is not the one that was meant.
  history_era integer not null,
  -- The day that is missing, on the board's calendar.
  for_day date not null,
  message text not null check (char_length(message) between 1 and 80),
  -- As in a cheer: the color this friend has for the other.
  color smallint not null check (color between 0 and 3),
  created_at timestamptz not null default now(),
  -- The phone of the person nudged was told.
  told boolean not null default false,
  -- The sender was told that the day is done, or needn't be.
  answered boolean not null default false,
  -- Reported by the person nudged: gone for them.
  reported boolean not null default false,
  unique (from_user_id, board_id, for_day),
  check (from_user_id <> to_user_id)
);
create index nudges_received_idx on public.nudges (to_user_id, created_at desc);
create index nudges_board_idx on public.nudges (board_id);
create index nudges_recent_idx on public.nudges (created_at);

-- Who doesn't want any.
create table public.nudge_refusals (
  user_id uuid primary key references auth.users (id) on delete cascade
);

-- Whose app knows nudges: it asked for them once. Older apps have neither the
-- switch nor a way to report a message, so nobody can nudge those people.
create table public.nudge_readers (
  user_id uuid primary key references auth.users (id) on delete cascade
);

alter table public.nudges enable row level security;
alter table public.nudge_refusals enable row level security;
alter table public.nudge_readers enable row level security;
revoke all on table public.nudges, public.nudge_refusals, public.nudge_readers from public, anon, authenticated, service_role;

alter table public.community_actions drop constraint if exists community_actions_action_check;
alter table public.community_actions add constraint community_actions_action_check
  check (action in ('search', 'everyone_page', 'follow', 'report', 'handle', 'flash_setting', 'following_boards', 'follower_boards', 'app_habit_start', 'cheer', 'nudge'));

-- ---------------------------------------------------------------------------
-- Who, and when
-- ---------------------------------------------------------------------------

-- Today on a board, while it isn't done. Null: done.
create function public.board_open_day(p_device_id uuid, p_at timestamptz)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select dates.today
  from public.devices devices
  join public.boards boards on boards.id = devices.board_id
  cross join lateral (select public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time) as today) dates
  where devices.id = p_device_id
    and not exists (
      select 1 from public.device_day_states states
      where states.device_id = devices.id and states.history_era = boards.active_history_era
        and states.local_date = dates.today and states.is_done
    );
$$;

-- Whether the week needs that day and every one after it. Not before Wednesday.
create function public.week_needs_day(p_device_id uuid, p_day date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select extract(isodow from p_day) >= 3 and exists (
    select 1 from public.board_week(p_device_id, date_trunc('week', p_day)::date) week
    where week.goal > week.days and week.goal - week.days = 8 - extract(isodow from p_day)
  );
$$;

-- The day a board can be nudged for: today, when the week needs every day that
-- is left. Not before Wednesday, and from 12:00 to 22:00 on the board's clock.
create function public.nudge_day(p_device_id uuid, p_at timestamptz)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select dates.today
  from public.devices devices
  join public.boards boards on boards.id = devices.board_id
  cross join lateral (
    select public.board_open_day(devices.id, p_at) as today, public.wall_clock(p_at, devices.timezone)::time as clock
  ) dates
  where devices.id = p_device_id
    and public.week_needs_day(devices.id, dates.today)
    and dates.clock >= '12:00' and dates.clock < '22:00'
    -- A press that hasn't reached us would make this a false alarm.
    and (devices.in_app or devices.last_seen_at >= p_at - interval '10 minutes')
    -- In use at all.
    and exists (
      select 1 from public.device_day_states states
      where states.device_id = devices.id and states.history_era = boards.active_history_era
        and states.is_done and states.local_date >= dates.today - 14
    );
$$;

-- Whether there are nudges for this person, and between these two.
create function public.nudges_on(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select settings.enabled and (settings.nudges or p_user = any (settings.nudge_trial)) from public.notification_settings settings), false);
$$;

create function public.nudges_on_trial(p_from uuid, p_to uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select array[p_from, p_to] <@ settings.nudge_trial from public.notification_settings settings), false);
$$;

-- As nudge_day, for people who try it: any day that isn't done.
create function public.nudge_trial_day(p_device_id uuid, p_at timestamptz)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select public.board_open_day(devices.id, p_at)
  from public.devices devices
  where devices.id = p_device_id
    and public.wall_clock(p_at, devices.timezone)::time >= '08:00' and public.wall_clock(p_at, devices.timezone)::time < '22:00'
    and (devices.in_app or devices.last_seen_at >= p_at - interval '10 minutes')
    -- On a board that never had a day the first press only ends its welcome.
    and exists (select 1 from public.device_day_states states where states.device_id = devices.id and states.is_done);
$$;

-- Whether one person may nudge the other: they follow each other, neither
-- blocked the other, and the other has an app that shows nudges and takes them.
create function public.may_nudge(p_from uuid, p_to uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_from <> p_to
    and (public.nudges_on_trial(p_from, p_to) or exists (select 1 from public.notification_settings settings where settings.nudges))
    and exists (
      select 1
      from public.device_memberships viewers
      join public.device_memberships owners
        on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_from
      where viewers.user_id = p_to and viewers.role = 'viewer' and viewers.status = 'approved'
    )
    and not public.community_blocked_between(p_from, p_to)
    and not exists (select 1 from public.nudge_refusals refusals where refusals.user_id = p_to)
    and exists (select 1 from public.nudge_readers readers where readers.user_id = p_to)
    -- Hidden: after several reports.
    and not exists (select 1 from public.profiles profiles where profiles.user_id = p_from and profiles.community_status in ('hidden', 'suspended'));
$$;

-- The boards one person can nudge now, or nudged already today.
create function public.nudge_boards(p_from uuid, p_at timestamptz)
returns table (device_id uuid, board_id uuid, user_id uuid, day date, is_sent boolean)
language sql
stable
security definer
set search_path = public
as $$
  select devices.id, devices.board_id, owners.user_id, days.day,
    exists (select 1 from public.nudges nudges where nudges.from_user_id = p_from and nudges.board_id = devices.board_id and nudges.for_day = days.day)
  from public.device_memberships viewers
  join public.device_memberships owners
    on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved'
  join public.devices devices on devices.id = viewers.device_id
  cross join lateral (
    select coalesce(
      public.nudge_day(devices.id, p_at),
      case when public.nudges_on_trial(p_from, owners.user_id) then public.nudge_trial_day(devices.id, p_at) end
    ) as day
  ) days
  where viewers.user_id = p_from and viewers.role = 'viewer' and viewers.status = 'approved'
    and days.day is not null
    and public.may_nudge(p_from, owners.user_id);
$$;

-- What still waits for a press: the nudges for today, while today isn't done
-- and the week still needs it.
create function public.waiting_nudges(p_user uuid, p_at timestamptz)
returns table (id uuid, device_id uuid, board_id uuid, from_user_id uuid, for_day date, message text, color smallint, created_at timestamptz, told boolean)
language sql
stable
security definer
set search_path = public
as $$
  select nudges.id, devices.id, nudges.board_id, nudges.from_user_id, nudges.for_day, nudges.message, nudges.color, nudges.created_at, nudges.told
  from public.nudges nudges
  join public.devices devices on devices.board_id = nudges.board_id
  join public.boards boards on boards.id = nudges.board_id and boards.active_history_era = nudges.history_era
  join public.device_memberships owners
    on owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = nudges.to_user_id
  where nudges.to_user_id = p_user
    and nudges.created_at > p_at - interval '1 day'
    and not nudges.reported
    and nudges.for_day = public.board_open_day(devices.id, p_at)
    and (public.week_needs_day(devices.id, nudges.for_day) or public.nudges_on_trial(nudges.from_user_id, nudges.to_user_id))
    and public.may_nudge(nudges.from_user_id, nudges.to_user_id);
$$;

-- ---------------------------------------------------------------------------
-- On the board
-- ---------------------------------------------------------------------------

-- Tells one board what waits: today's light blinks from then on, slowly for one
-- friend and faster for each more. One command for each new nudge: after a
-- press it stays off until another friend nudges. When nothing waits any more
-- (switched off, blocked, reported, the week no longer needs today), it ends.
-- The caller holds the lock of the board's commands. Answers whether it sent one.
create function public.play_nudges(p_device_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  board public.devices;
  owner uuid;
  seen record;
  friends integer[];
  newest uuid;
  latest timestamptz;
  day date;
  wanted jsonb;
begin
  select devices.* into board from public.devices devices
  where devices.id = p_device_id
    and not devices.in_app
    and devices.last_seen_at >= now() - interval '2 minutes'
  -- Somebody is changing this board just now, maybe waiting for its lock: at the next run.
  for key share skip locked;
  if not found then
    return false;
  end if;
  select owners.user_id into owner from public.device_memberships owners
  where owners.device_id = board.id and owners.role = 'owner' and owners.status = 'approved';

  -- What the board reported last, of the habit it has now.
  select snapshots.day_log, snapshots.settings into seen
  from public.device_runtime_snapshots snapshots
  left join public.boards boards on boards.id = board.board_id
  where snapshots.device_id = board.id
    and greatest(snapshots.created_at, coalesce(snapshots.generated_at, snapshots.created_at))
        >= coalesce(greatest(board.last_factory_reset_at, boards.history_era_started_at, board.carries_board_since), '-infinity'::timestamptz)
    and board.recovery_state is distinct from 'recovering'
    and snapshots.revision > coalesce(board.took_over_at_revision, -1)
  order by snapshots.revision desc, snapshots.created_at desc
  limit 1;
  if not found or coalesce(seen.settings ->> 'art_caps', '') !~ '^([2-9]|[1-9][0-9]{1,2})$' then
    return false;
  end if;

  -- Each friend has one a day. Not of those whose flashes are turned off for this person.
  select array_agg(waiting.color::integer order by waiting.created_at), (array_agg(waiting.id order by waiting.created_at desc))[1], max(waiting.created_at), max(waiting.for_day)
  into friends, newest, latest, day
  from public.waiting_nudges(owner, now()) waiting
  where waiting.device_id = board.id
    and board.flash_for_following
    and not exists (
      select 1
      from public.device_memberships viewers
      join public.device_memberships senders
        on senders.device_id = viewers.device_id and senders.role = 'owner' and senders.status = 'approved' and senders.user_id = waiting.from_user_id
      where viewers.user_id = owner and viewers.role = 'viewer' and viewers.status = 'approved' and not viewers.celebration_enabled
    );
  if friends is null then
    if not seen.settings ? 'nudge' then
      return false;
    end if;
    wanted := 'false';
  else
    if exists (
      select 1 from public.device_commands commands
      where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status = 'applied' and commands.requested_at >= latest
    ) then
      return false;
    end if;
    -- The board is still in yesterday, or already in tomorrow.
    if (seen.day_log ->> 'end')::date is distinct from day then
      return false;
    end if;
    wanted := jsonb_build_object(
      'id', newest,
      -- The board ends it by itself with its own next day. An hour more, for the night the clocks change.
      'until', to_char(timezone('UTC', date_trunc('second', now()) + (day + 1 + board.day_reset_time - date_trunc('second', public.wall_clock(now(), board.timezone))) + interval '1 hour'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      -- As in a cheer.
      'colors', (select jsonb_agg((array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[color + 1] order by place) from unnest(friends[1:4]) with ordinality as colors(color, place)),
      -- From one pulse to the next, as in lib/nudge-picture.ts.
      'beat_ms', (array[2800, 1500, 900, 600])[least(cardinality(friends), 4)]
    );
  end if;

  -- One that the board refused or never took doesn't count, but isn't repeated at once.
  if exists (
    select 1 from public.device_commands commands
    where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status <> 'applied' and commands.requested_at > now() - interval '2 minutes'
  ) then
    return false;
  end if;
  -- The limits of a board's commands count what an app sends. Well below them, so that its owner never waits for this.
  if (
    select count(*) filter (where commands.status in ('queued', 'delivered') and commands.requested_at > now() - interval '24 hours') >= 10
      or count(*) filter (where commands.status <> 'cancelled' and commands.requested_at > now() - interval '1 hour') >= 60
    from public.device_commands commands
    where commands.device_id = board.id and commands.requested_at > now() - interval '24 hours'
  ) then
    return false;
  end if;

  begin
    insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
    values (board.id, 'apply_board_art', jsonb_build_object('nudge', wanted), null, 'nudge:' || gen_random_uuid()::text);
  exception when raise_exception then
    -- The board's queue is full: later.
    return false;
  end;
  return true;
end;
$$;

-- Every few minutes: what a busy board missed, and boards that blink for nothing. Null: nudges are off.
create function public.play_waiting_nudges()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  board uuid;
  played integer := 0;
begin
  -- One run at a time.
  if not pg_try_advisory_xact_lock(hashtextextended('addone.waiting-nudges', 0)) then
    return 0;
  end if;
  -- Fifty at most: their commands wait until the end of this. The others have their turn at the next run.
  for board in
    select devices.id
    from public.devices devices
    cross join lateral (
      select snapshots.settings from public.device_runtime_snapshots snapshots
      where snapshots.device_id = devices.id
      order by snapshots.revision desc, snapshots.created_at desc
      limit 1
    ) seen
    where not devices.in_app and devices.last_seen_at >= now() - interval '2 minutes'
      and coalesce(seen.settings ->> 'art_caps', '') ~ '^([2-9]|[1-9][0-9]{1,2})$'
      and (
        devices.flash_for_following and exists (
          select 1 from public.nudges nudges
          where nudges.board_id = devices.board_id and nudges.created_at > now() - interval '1 day' and not nudges.reported
            and nudges.for_day = public.board_open_day(devices.id, now())
            and not exists (
              select 1 from public.device_commands commands
              where commands.device_id = devices.id and commands.request_key like 'nudge:%' and commands.status = 'applied' and commands.requested_at >= nudges.created_at
            )
        )
        or seen.settings ? 'nudge' and (not devices.flash_for_following or not exists (
          select 1 from public.device_memberships owners
          cross join lateral public.waiting_nudges(owners.user_id, now()) waiting
          where owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved' and waiting.device_id = devices.id
        ))
      )
    order by random()
    limit 50
  loop
    if pg_try_advisory_xact_lock(hashtextextended('addone.device-commands.' || board::text, 0)) and public.play_nudges(board) then
      played := played + 1;
    end if;
  end loop;
  -- Switched off, it still ends what blinks.
  if played = 0 and not (select settings.enabled and (settings.nudges or cardinality(settings.nudge_trial) > 0) from public.notification_settings settings) then
    return null;
  end if;
  return played;
end;
$$;

-- After somebody turned something off: their boards stop at once, a busy one at the next run.
create function public.settle_nudges(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  board uuid;
begin
  for board in
    select owners.device_id from public.device_memberships owners
    where owners.user_id = p_user and owners.role = 'owner' and owners.status = 'approved'
    order by owners.device_id
  loop
    if pg_try_advisory_xact_lock(hashtextextended('addone.device-commands.' || board::text, 0)) then
      perform public.play_nudges(board);
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- The app
-- ---------------------------------------------------------------------------

-- Whom I can nudge today, whom I nudged, and what waits for my press.
create function public.get_nudges()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.nudges_on(auth.uid()) then
    insert into public.nudge_readers (user_id)
    select auth.uid() where not exists (select 1 from public.nudge_readers readers where readers.user_id = auth.uid())
    on conflict do nothing;
  end if;
  return (
  with switch as materialized (
    select public.nudges_on(auth.uid()) as is_on
  ), boards as materialized (
    select boards.* from switch cross join lateral public.nudge_boards(auth.uid(), now()) boards where switch.is_on
  )
  select jsonb_build_object(
    'available', (select switch.is_on from switch),
    'allowed', not exists (select 1 from public.nudge_refusals refusals where refusals.user_id = auth.uid()),
    'open', coalesce((
      select jsonb_agg(jsonb_build_object(
        'board_id', boards.board_id, 'user_id', boards.user_id, 'day', boards.day,
        'name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone')
      ) order by profiles.display_name, boards.board_id)
      from boards
      left join public.profiles profiles on profiles.user_id = boards.user_id
      where not boards.is_sent
    ), '[]'::jsonb),
    'sent', coalesce((
      select jsonb_agg(jsonb_build_object('board_id', boards.board_id, 'user_id', boards.user_id, 'day', boards.day))
      from boards where boards.is_sent
    ), '[]'::jsonb),
    'received', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', waiting.id, 'user_id', waiting.from_user_id, 'board_id', waiting.board_id, 'day', waiting.for_day,
        'message', waiting.message, 'color', waiting.color,
        'name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone'),
        'handle', profiles.username,
        'avatar_url', public.community_avatar_url(profiles.user_id, profiles.avatar_url, true)
      ) order by waiting.created_at desc)
      from switch
      cross join lateral public.waiting_nudges(auth.uid(), now()) waiting
      left join public.profiles profiles on profiles.user_id = waiting.from_user_id
      where switch.is_on
    ), '[]'::jsonb)
  )
  );
end;
$$;

-- Answers "sent", also when it was sent before; "words" when the message can't
-- go out; or "closed" when I can't nudge this board now, or not for that day.
create function public.send_nudge(p_board_id uuid, p_message text, p_day date)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  -- As cleanNudge in lib/nudges.ts: one line, and nothing in it that can't be seen or turns the writing around.
  -- The joiner U+200D stays only where it joins the parts of an emoji.
  said text := btrim(regexp_replace(regexp_replace(regexp_replace(coalesce(p_message, ''), '\s+', ' ', 'g'),
    '[\u0001-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0]', '', 'g'),
    '(^|[[:alnum:][:space:][:punct:]])\u200D+', '\1', 'g'));
  target record;
  friend_color smallint;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;
  if char_length(said) not between 1 and 80 or said ~ '^[\s\u200D\uFE00-\uFE0F]*$' then
    raise exception 'A nudge has 1 to 80 characters.';
  end if;
  if not public.nudges_on(me) then
    return jsonb_build_object('status', 'closed');
  end if;
  if not public.community_take_action(me, 'nudge', 60, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;
  -- The same links as in lib/nudges.ts.
  if said ~* '(https?:|www\.|@[^\s@]+\.|[^\s.]\.(com|net|org|io|co|app|me|ly|gg|ru|info|link|xyz)([^[:alpha:]]|$))' or not public.community_text_allowed(said) then
    return jsonb_build_object('status', 'words');
  end if;
  select boards.* into target from public.nudge_boards(me, now()) boards where boards.board_id = p_board_id;
  if not found or target.day is distinct from p_day then
    return jsonb_build_object('status', 'closed');
  end if;
  -- A second try, after an answer that got lost.
  if target.is_sent then
    return jsonb_build_object('status', 'sent');
  end if;

  -- The color this friend has, or gets, as in cheer_people. One friend after the other, or two choose the same.
  perform pg_advisory_xact_lock(hashtextextended('addone.cheers.' || target.user_id::text, 0));
  insert into public.cheer_colors (user_id, friend_id, color)
  select target.user_id, me, colors.color
  from generate_series(0, 3) as colors(color)
  left join public.cheer_colors taken on taken.user_id = target.user_id and taken.color = colors.color
  group by colors.color
  order by count(taken.friend_id), colors.color
  limit 1
  on conflict do nothing;
  select colors.color into friend_color from public.cheer_colors colors where colors.user_id = target.user_id and colors.friend_id = me;
  insert into public.nudges (from_user_id, to_user_id, board_id, history_era, for_day, message, color)
  select me, target.user_id, boards.id, boards.active_history_era, target.day, said, friend_color
  from public.boards boards where boards.id = target.board_id
  on conflict do nothing;

  -- A board that is busy has its turn at the next run of play_waiting_nudges.
  if pg_try_advisory_xact_lock(hashtextextended('addone.device-commands.' || target.device_id::text, 0)) then
    perform public.play_nudges(target.device_id);
  end if;
  return jsonb_build_object('status', 'sent');
end;
$$;

-- Reports a message I got. It goes along, and is gone for me.
create function public.report_nudge(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  nudge record;
  said text;
  answer jsonb;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;
  select nudges.from_user_id, nudges.message, nudges.for_day into nudge
  from public.nudges nudges where nudges.id = p_id and nudges.to_user_id = me;
  if not found then
    return jsonb_build_object('status', 'ok');
  end if;
  said := format('Nudge for %s: %s', nudge.for_day, nudge.message);
  answer := public.report_user(nudge.from_user_id, p_reason, said);
  if answer ->> 'status' = 'ok' then
    -- One open report for each reason: another message joins it, in front, so that it is never the one cut off.
    update public.user_reports reports set details = left(concat_ws(E'\n', said, reports.details), 1000)
    where reports.reporter_user_id = me and reports.reported_user_id = nudge.from_user_id and reports.reason = p_reason
      and reports.status = 'open' and position(said in coalesce(reports.details, '')) = 0;
    update public.nudges set reported = true where id = p_id;
    perform public.settle_nudges(me);
  end if;
  return answer;
end;
$$;

-- "Let friends nudge me". Off, what waits is gone, too.
create function public.allow_nudges(p_allowed boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  if p_allowed then
    delete from public.nudge_refusals where user_id = auth.uid();
  else
    insert into public.nudge_refusals (user_id) values (auth.uid()) on conflict do nothing;
    perform public.settle_nudges(auth.uid());
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- On the phone
-- ---------------------------------------------------------------------------

-- "nudge": somebody nudged me. "nudged": somebody I nudged did it. One switch for both, on from the start.
alter table public.notification_choices add column nudge boolean not null default true;
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('week', 'people', 'cheer', 'restart', 'followers', 'checkins', 'nudge', 'nudged'));
drop index public.notifications_once_a_day_idx;
create unique index notifications_once_a_day_idx on public.notifications (user_id, kind, local_date)
  where kind not in ('followers', 'checkins', 'nudge', 'nudged');

-- Apps that don't know the choice leave it as it is.
drop function public.set_notification_choices(boolean, boolean, boolean, boolean, boolean, boolean);
create function public.set_notification_choices(
  p_week boolean, p_people boolean, p_cheer boolean, p_restart boolean, p_followers boolean, p_checkins boolean, p_nudge boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  insert into public.notification_choices as kept (user_id, week, people, cheer, restart, followers, checkins, nudge)
  values (auth.uid(), p_week, p_people, p_cheer, p_restart, p_followers, p_checkins, coalesce(p_nudge, true))
  on conflict (user_id) do update
    set week = excluded.week, people = excluded.people, cheer = excluded.cheer, restart = excluded.restart,
        followers = excluded.followers, checkins = excluded.checkins, nudge = coalesce(p_nudge, kept.nudge);
end;
$$;

-- What a nudge says is read here and never written into notifications.
create function public.claim_nudges(p_user uuid, p_phones jsonb, p_wants boolean, p_told_of_checkins boolean, p_today date, p_at timestamptz)
returns jsonb[]
language plpgsql
security definer
set search_path = public
as $$
declare
  answer jsonb[] := '{}';
  named jsonb;
  ids uuid[];
  claimed uuid;
begin
  if not p_wants then
    update public.nudges set told = true where to_user_id = p_user and not told;
    update public.nudges set answered = true where from_user_id = p_user and not answered;
    return answer;
  end if;

  -- A second one within ten minutes waits for the others.
  if not exists (
    select 1 from public.notifications sent where sent.user_id = p_user and sent.kind = 'nudge' and sent.claimed_at > p_at - interval '10 minutes'
  ) then
    select array_agg(waiting.id),
      jsonb_agg(jsonb_build_object('name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone'), 'message', waiting.message) order by waiting.created_at)
    into ids, named
    from public.waiting_nudges(p_user, p_at) waiting
    left join public.profiles profiles on profiles.user_id = waiting.from_user_id
    where not waiting.told;
    if named is not null then
      insert into public.notifications (user_id, kind, local_date, claimed_at) values (p_user, 'nudge', p_today, p_at) returning id into claimed;
      update public.nudges set told = true where id = any (ids);
      answer := answer || jsonb_build_object('id', claimed, 'kind', 'nudge', 'phones', p_phones, 'people', named);
    end if;
  end if;

  -- They did it. Whoever hears of every check-in hears of this one there, but only on the day itself.
  select array_agg(done.id), jsonb_agg(distinct jsonb_build_object('name', done.name)) filter (where not (p_told_of_checkins and done.is_today))
  into ids, named
  from (
    select nudges.id, nudges.for_day = public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time) as is_today,
      coalesce(nullif(btrim(profiles.display_name), ''), 'Someone') as name
    from public.nudges nudges
    join public.devices devices on devices.board_id = nudges.board_id
    left join public.profiles profiles on profiles.user_id = nudges.to_user_id
    where nudges.from_user_id = p_user and not nudges.answered and nudges.created_at > p_at - interval '1 day'
      and exists (
        select 1 from public.device_day_states states
        where states.device_id = devices.id and states.history_era = nudges.history_era and states.local_date = nudges.for_day and states.is_done
      )
      -- Only while I may see that board.
      and exists (
        select 1 from public.device_memberships viewers
        where viewers.device_id = devices.id and viewers.user_id = p_user and viewers.role = 'viewer' and viewers.status = 'approved'
      )
      and not public.community_blocked_between(p_user, nudges.to_user_id)
  ) done;
  update public.nudges set answered = true where id = any (ids);
  if named is not null then
    insert into public.notifications (user_id, kind, local_date, claimed_at) values (p_user, 'nudged', p_today, p_at) returning id into claimed;
    answer := answer || jsonb_build_object('id', claimed, 'kind', 'nudged', 'phones', p_phones, 'people', named);
  end if;
  return answer;
end;
$$;

do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    ['public.get_notification_choices()', $a$'checkins', coalesce(choices.checkins, false)$a$, $b$'checkins', coalesce(choices.checkins, false),
    'nudge', coalesce(choices.nudge, true)$b$],
    ['public.claim_notifications(timestamptz)', $a$coalesce(bool_and(choices.checkins), false) as checkins$a$, $b$coalesce(bool_and(choices.checkins), false) as checkins,
      coalesce(bool_and(choices.nudge), true) as nudge$b$],
    ['public.claim_notifications(timestamptz)', $a$  delete from public.cheers where created_at < p_at - interval '120 days';$a$, $b$  delete from public.cheers where created_at < p_at - interval '120 days';
  delete from public.nudges where created_at < p_at - interval '120 days';$b$],
    ['public.claim_notifications(timestamptz)', $a$    -- For those who asked for more: by day,$a$, $b$    -- Nudges, and what became of them: by day, as soon as they are there.
    if clock::time >= '08:00' and clock::time < '21:30' and public.nudges_on(person.user_id) then
      answer := answer || public.claim_nudges(person.user_id, person.phones, person.nudge, person.checkins, today, p_at);
    end if;

    -- For those who asked for more: by day,$b$],
    -- A nudge said it already.
    ['public.claim_notifications(timestamptz)', $a$    if person.week then$a$, $b$    if person.week and not exists (
      select 1 from public.notifications sent where sent.user_id = person.user_id and sent.kind = 'nudge' and sent.local_date = today
    ) then$b$],
    ['public.forget_notifications_of_deleted_account()', $a$delete from public.cheers where from_user_id = new.user_id or to_user_id = new.user_id;$a$, $b$delete from public.cheers where from_user_id = new.user_id or to_user_id = new.user_id;
  delete from public.nudges where from_user_id = new.user_id or to_user_id = new.user_id;
  delete from public.nudge_readers where user_id = new.user_id;
  delete from public.nudge_refusals where user_id = new.user_id;$b$],
    -- An owner's choice of art neither takes a waiting nudge along nor cancels it.
    ['public.send_board_art_from_app(uuid,jsonb)', $a$and not commands.payload ? 'expires_at'$a$, $b$and not commands.payload ? 'expires_at'
      and not commands.payload ? 'nudge'$b$],
    ['public.send_board_art_from_app(uuid,jsonb)', $a$and commands.payload ? 'expires_at' = passing;$a$, $b$and commands.payload ? 'expires_at' = passing
    and not commands.payload ? 'nudge';$b$],
    ['public.community_switch_functions()', $a$'see_cheers'$a$, $b$'see_cheers', 'get_nudges', 'send_nudge'$b$]
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if (length(body) - length(replace(body, change[2], ''))) <> length(change[2]) then
      raise exception '% is not the version this migration changes: %', change[1], change[2];
    end if;
    execute replace(body, change[2], change[3]);
  end loop;
end;
$$;

revoke all on function
  public.board_open_day(uuid, timestamptz),
  public.week_needs_day(uuid, date),
  public.nudge_day(uuid, timestamptz),
  public.nudges_on(uuid),
  public.nudges_on_trial(uuid, uuid),
  public.nudge_trial_day(uuid, timestamptz),
  public.may_nudge(uuid, uuid),
  public.nudge_boards(uuid, timestamptz),
  public.waiting_nudges(uuid, timestamptz),
  public.play_nudges(uuid),
  public.play_waiting_nudges(),
  public.settle_nudges(uuid),
  public.get_nudges(),
  public.send_nudge(uuid, text, date),
  public.report_nudge(uuid, text),
  public.allow_nudges(boolean),
  public.claim_nudges(uuid, jsonb, boolean, boolean, date, timestamptz),
  public.set_notification_choices(boolean, boolean, boolean, boolean, boolean, boolean, boolean)
from public, anon, authenticated;
grant execute on function
  public.report_nudge(uuid, text),
  public.allow_nudges(boolean),
  public.set_notification_choices(boolean, boolean, boolean, boolean, boolean, boolean, boolean)
to authenticated;
grant execute on function public.play_waiting_nudges() to service_role;
-- get_nudges and send_nudge are open while People is.
select public.apply_community_switch();

commit;
