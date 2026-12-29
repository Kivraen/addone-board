begin;
set local lock_timeout = '5s';

-- Cheers without a limit (the maintainer, 2026-12-28): the same check-in can be cheered
-- again and again.
--
-- The app gathers quick taps and sends them as one: p_times. The board plays
-- each such volley at once, up to four comets of one friend behind each other.
-- One row stays one row, with how many times; the phone is still told once a day.
--
-- Two values, changed without a new app:
--   cheers_a_day   null: no limit. A number: that many for one check-in.
--   cheer_pause    how long a board rests between two cheers.
-- As it was before: update public.notification_settings
--   set cheers_a_day = 1, cheer_pause = '1 hour';
--
-- Apps before this send no p_times and cheer once, as they always did.

alter table public.notification_settings
  add column cheers_a_day integer check (cheers_a_day between 1 and 1000),
  add column cheer_pause interval not null default '4 seconds' check (cheer_pause between interval '4 seconds' and interval '1 day');
alter table public.cheers add column times integer not null default 1 check (times between 1 and 1000);
-- How many of them this board has played.
alter table public.cheer_plays add column times integer not null default 1;

-- A board rests between cheers, for an hour after one that failed, and plays at
-- most 20 an hour and 100 a day: its commands have a limit that its owner needs
-- too. What waits then plays together.
create function public.cheer_must_wait(p_device_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select count(*) filter (where commands.requested_at > now() - settings.cheer_pause) > 0
    or count(*) filter (where commands.requested_at > now() - interval '1 hour' and (
      commands.status in ('failed', 'cancelled') or (commands.status <> 'applied' and commands.requested_at < now() - interval '2 minutes'))) > 0
    or count(*) filter (where commands.requested_at > now() - interval '1 hour') >= 20
    or count(*) >= 100
  from public.notification_settings settings
  left join public.device_commands commands
    on commands.device_id = p_device_id and commands.kind = 'apply_board_art' and commands.request_key like 'cheer:%'
      and commands.requested_at > now() - interval '1 day'
  group by settings.cheer_pause;
$$;
revoke all on function public.cheer_must_wait(uuid) from public, anon, authenticated;

do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    ['public.play_cheers(uuid)', $a$  if exists (
    select 1 from public.device_commands commands
    where commands.device_id = board.id and commands.kind = 'apply_board_art'
      and commands.request_key like 'cheer:%' and commands.requested_at > now() - interval '1 hour'
  ) then$a$, $b$  if public.cheer_must_wait(board.id) then$b$, '1'],
    -- Only what is new: each friend once, then their second, up to four.
    ['public.play_cheers(uuid)', $a$select array_agg(landing.id),$a$, $b$select array_agg(distinct landing.id),$b$, '1'],
    ['public.play_cheers(uuid)', $a$order by landing.for_week desc$a$, $b$order by turns.turn, landing.for_week desc$b$, '3'],
    ['public.play_cheers(uuid)', $a$cheers.week_start is not null as for_week,$a$, $b$cheers.week_start is not null as for_week, cheers.times - coalesce(played.times, 0) as news,$b$, '1'],
    ['public.play_cheers(uuid)', $a$      from public.cheers cheers
      where$a$, $b$      from public.cheers cheers
      left join public.cheer_plays played on played.cheer_id = cheers.id and played.device_id = board.id
      where$b$, '1'],
    ['public.play_cheers(uuid)', $a$not exists (select 1 from public.cheer_plays plays where plays.cheer_id = cheers.id and plays.device_id = board.id)$a$, $b$cheers.times > coalesce(played.times, 0)$b$, '1'],
    ['public.play_cheers(uuid)', $a$  ) landing;$a$, $b$  ) landing
  cross join lateral generate_series(1, case when landing.nth = 1 then least(landing.news, 4) else 1 end) as turns(turn);$b$, '1'],
    ['public.play_cheers(uuid)', $a$insert into public.cheer_plays (cheer_id, device_id, command_id) select ids.id, board.id, sent from unnest(waiting) as ids(id);$a$, $b$insert into public.cheer_plays (cheer_id, device_id, command_id, times)
  select cheers.id, board.id, sent, cheers.times from public.cheers cheers where cheers.id = any (waiting)
  on conflict (cheer_id, device_id) do update set command_id = excluded.command_id, times = excluded.times;$b$, '1'],
    ['public.play_waiting_cheers()', $a$not exists (
        select 1 from public.device_commands commands
        where commands.device_id = devices.id and commands.kind = 'apply_board_art'
          and commands.request_key like 'cheer:%' and commands.requested_at > now() - interval '1 hour'
      )$a$, $b$not public.cheer_must_wait(devices.id)$b$, '1'],
    ['public.play_waiting_cheers()', $a$plays.device_id = devices.id)$a$, $b$plays.device_id = devices.id and plays.times >= cheers.times)$b$, '1'],
    -- The app: how often, and what the limit is.
    ['public.get_cheers()', $a$    'received', coalesce(($a$, $b$    'a_day', (select settings.cheers_a_day from public.notification_settings settings),
    'received', coalesce(($b$, '1'],
    ['public.get_cheers()', $a$'day', mine.for_day,$a$, $b$'day', mine.for_day, 'times', mine.times,$b$, '1'],
    ['public.get_cheers()', $a$'day', cheers.for_day,$a$, $b$'day', cheers.for_day, 'times', cheers.times,$b$, '1']
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if length(body) - length(replace(body, change[2], '')) <> change[4]::integer * length(change[2]) then
      raise exception '% is not the version this migration changes: %', change[1], change[2];
    end if;
    execute replace(body, change[2], change[3]);
  end loop;
end;
$$;

-- As before. p_times: how many taps there were; with it, somebody already
-- cheered today is cheered again. Without it, once.
drop function public.cheer_people(uuid[], date[], uuid[]);
create function public.cheer_people(p_user_ids uuid[], p_days date[] default null, p_boards uuid[] default null, p_times integer default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  person uuid;
  told_of date;
  only_board uuid;
  day date;
  week date;
  friend_color smallint;
  board uuid;
  sent uuid[] := '{}';
  a_day integer := (select settings.cheers_a_day from public.notification_settings settings);
  is_again boolean;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;
  if coalesce(cardinality(p_user_ids), 0) > 20 then
    raise exception 'Too many people at once.';
  end if;
  if not (select settings.enabled and settings.cheers from public.notification_settings settings)
    or exists (select 1 from public.profiles profiles where profiles.user_id = me and profiles.community_status = 'suspended') then
    return jsonb_build_object('cheered', '[]'::jsonb);
  end if;
  if not public.community_take_action(me, 'cheer', 120, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  for person, only_board, told_of in
    select ids.id, ids.board, min(ids.day)
    from unnest(p_user_ids, coalesce(p_days, '{}'), coalesce(p_boards, '{}')) as ids(id, day, board)
    where ids.id <> me
    group by ids.id, ids.board
    -- For the whole person last: then a board cheered in the same call closes it.
    order by ids.id, ids.board nulls last
  loop
    select open.for_day, open.week_start into day, week from public.open_cheer(me, person, now(), only_board) open;
    is_again := false;
    if day is null and p_times is not null then
      -- Cheered already: again for today's check-in, while it stands and the limit allows it.
      select checked.day, coalesce(sum(cheers.times), 0) between 1 and coalesce(a_day - 1, 999) into day, is_again
      from (select public.followed_checked_in(me, person, now(), only_board) as day) checked
      left join public.cheers cheers on cheers.from_user_id = me and cheers.to_user_id = person and cheers.for_day = checked.day
        and (only_board is null or cheers.board_id is null or cheers.board_id = only_board)
      group by checked.day;
      week := null;
      continue when not is_again;
    end if;
    continue when day is null or (told_of is not null and told_of is distinct from day and told_of is distinct from week);
    -- One friend after the other, or two at once choose the same color. In the order of the people, so that nobody
    -- waits for each other.
    perform pg_advisory_xact_lock(hashtextextended('addone.cheers.' || person::text, 0));
    -- The first four friends each get a color of their own; after that the one with the fewest friends.
    insert into public.cheer_colors (user_id, friend_id, color)
    select person, me, colors.color
    from generate_series(0, 3) as colors(color)
    left join public.cheer_colors taken on taken.user_id = person and taken.color = colors.color
    group by colors.color
    order by count(taken.friend_id), colors.color
    limit 1
    on conflict do nothing;
    select colors.color into friend_color from public.cheer_colors colors where colors.user_id = person and colors.friend_id = me;
    insert into public.cheers as cheers (from_user_id, to_user_id, board_id, for_day, week_start, color, times)
    values (me, person, only_board, day, week, friend_color, least(greatest(coalesce(p_times, 1), 1), 100, a_day))
    on conflict (from_user_id, to_user_id, for_day, board_id)
      do update set times = least(cheers.times + excluded.times, coalesce(a_day, 1000)), seen = false
      where is_again;
    if found then
      sent := sent || person;
    end if;
  end loop;

  -- A board that is busy plays it at the next run of play_waiting_cheers.
  for board in
    select owners.device_id from public.device_memberships owners
    join public.devices devices on devices.id = owners.device_id and not devices.in_app
    where owners.user_id = any (sent) and owners.role = 'owner' and owners.status = 'approved'
  loop
    if pg_try_advisory_xact_lock(hashtextextended('addone.device-commands.' || board::text, 0)) then
      perform public.play_cheers(board);
    end if;
  end loop;
  return jsonb_build_object('cheered', to_jsonb(sent));
end;
$$;
revoke all on function public.cheer_people(uuid[], date[], uuid[], integer) from public, anon, authenticated;
-- Open while People is.
select public.apply_community_switch();

commit;
