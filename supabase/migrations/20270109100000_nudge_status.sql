begin;
set local lock_timeout = '5s';

-- Who can be nudged and when, and what became of a nudge (the maintainer, 2026-12-28).
-- * Only whoever did theirs today can nudge: one of their boards is enough, and a complete week counts.
-- * Nobody whose week is complete. Otherwise on any day, not only when the week needs every day that is left.
-- * Also while a board is away: its light starts when it is back, and the phone is told then, because a press
--   there may not have reached us.
-- * A nudge stays "sent" while the board is away. Until now it was forgotten ten minutes after its last contact.
-- * A complete week is cheered instead, also on its days without a check-in, and again and again as a check-in is
--   (cheer_people). The board plays the plus into the day that reached the goal, never into today.
-- * When it was sent, and whether the board blinks. A picture in the app is dark while the real board is away.

-- The week isn't complete. A habit without a weekly goal always needs its day.
create or replace function public.week_needs_day(p_device_id uuid, p_day date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1 from public.board_week(p_device_id, date_trunc('week', p_day)::date) week
    where week.goal > 0 and week.days >= week.goal
  );
$$;

-- The day on which this board can be nudged. Null: it is done, its week is complete, or nobody uses it.
create or replace function public.nudge_day(p_device_id uuid, p_at timestamptz)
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
    select public.board_open_day(devices.id, p_at) as today
  ) dates
  where devices.id = p_device_id
    and public.week_needs_day(devices.id, dates.today)
    and exists (
      select 1 from public.device_day_states states
      where states.device_id = devices.id and states.history_era = boards.active_history_era
        and states.is_done and states.local_date >= dates.today - 14
    );
$$;

-- As nudge_day, for people who try it: also a board that wasn't used lately.
create or replace function public.nudge_trial_day(p_device_id uuid, p_at timestamptz)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select dates.today
  from public.devices devices
  cross join lateral (select public.board_open_day(devices.id, p_at) as today) dates
  where devices.id = p_device_id
    and public.week_needs_day(devices.id, dates.today)
    -- On a board that never had a day the first press only ends its welcome.
    and exists (select 1 from public.device_day_states states where states.device_id = devices.id and states.is_done);
$$;

-- Whether this person did theirs: today on one of their boards, or its week is complete.
create function public.did_mine(p_user uuid, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.device_memberships owners
    join public.devices devices on devices.id = owners.device_id
    join public.boards boards on boards.id = devices.board_id
    cross join lateral (select public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time) as today) dates
    where owners.user_id = p_user and owners.role = 'owner' and owners.status = 'approved'
      and (not public.week_needs_day(devices.id, dates.today) or exists (
        select 1 from public.device_day_states states
        where states.device_id = devices.id and states.history_era = boards.active_history_era
          and states.local_date = dates.today and states.is_done
      ))
  );
$$;

-- The Monday of this week, on the clock of a board of theirs that I follow and that has all its days. Null: none.
create function public.followed_full_week(p_follower uuid, p_person uuid, p_at timestamptz, p_board uuid default null)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select max(weeks.start)
  from public.device_memberships viewers
  join public.device_memberships owners
    on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_person
  join public.devices devices on devices.id = viewers.device_id
  cross join lateral (
    select date_trunc('week', public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time))::date as start
  ) weeks
  cross join lateral public.board_week(devices.id, weeks.start) week
  where viewers.user_id = p_follower and viewers.role = 'viewer' and viewers.status = 'approved'
    and (p_board is null or devices.board_id = p_board)
    and not public.community_blocked_between(p_follower, p_person)
    and week.goal > 0 and week.days >= week.goal;
$$;
revoke all on function public.did_mine(uuid, timestamptz), public.followed_full_week(uuid, uuid, timestamptz, uuid) from public, anon, authenticated;

-- My nudges for a day that is still open. `state`:
--   lit      the board blinks for it
--   waiting  the board is away; it gets the light when it is back
--   seen     a press stopped the light
--   sent     nothing to tell: it is on its way, their board can't blink, or the light ended otherwise
-- Who turned my flashes off, or reported me, isn't told on: that reads "lit", as the picture does, or "sent".
create function public.nudges_sent(p_user uuid, p_at timestamptz)
returns table (board_id uuid, user_id uuid, day date, sent_at timestamptz, state text)
language sql
stable
security definer
set search_path = public
as $$
  select nudges.board_id, nudges.to_user_id, nudges.for_day, nudges.created_at,
    case
      when devices.in_app or coalesce(seen.settings ->> 'art_caps', '') !~ '^([2-9]|[1-9][0-9]{1,2})$' then 'sent'
      -- Pressed for this one, or for a newer one of another friend.
      when seen.settings ->> 'nudge_stopped' = 'true' and (exists (
        select 1 from public.nudges stopped
        where stopped.board_id = nudges.board_id and stopped.id::text = seen.settings ->> 'nudge_id' and stopped.created_at >= nudges.created_at
      ) or exists (
        select 1 from public.device_commands commands
        where commands.device_id = devices.id and commands.request_key like 'nudge:%'
          and commands.payload -> 'nudge' ->> 'id' = seen.settings ->> 'nudge_id' and commands.requested_at >= nudges.created_at
      )) then 'seen'
      when not exists (select 1 from public.waiting_nudges(nudges.to_user_id, p_at) waiting where waiting.id = nudges.id) then 'sent'
      when devices.last_seen_at is null or devices.last_seen_at < p_at - interval '10 minutes' then 'waiting'
      when not devices.flash_for_following or exists (
        select 1
        from public.device_memberships back
        join public.device_memberships mine
          on mine.device_id = back.device_id and mine.role = 'owner' and mine.status = 'approved' and mine.user_id = p_user
        where back.user_id = nudges.to_user_id and back.role = 'viewer' and back.status = 'approved' and not back.celebration_enabled
      ) or exists (
        select 1 from public.device_commands commands
        where commands.device_id = devices.id and commands.request_key like 'nudge:%' and commands.status = 'applied' and commands.requested_at >= nudges.created_at
      ) then 'lit'
      else 'sent'
    end
  from public.nudges nudges
  join public.devices devices on devices.board_id = nudges.board_id
  join public.boards boards on boards.id = nudges.board_id and boards.active_history_era = nudges.history_era
  join public.device_memberships viewers
    on viewers.device_id = devices.id and viewers.role = 'viewer' and viewers.status = 'approved' and viewers.user_id = p_user
  left join lateral (
    select snapshots.settings from public.device_runtime_snapshots snapshots
    where snapshots.device_id = devices.id
    order by snapshots.revision desc, snapshots.created_at desc
    limit 1
  ) seen on true
  where nudges.from_user_id = p_user
    and nudges.created_at > p_at - interval '26 hours'
    and nudges.for_day = public.board_open_day(devices.id, p_at)
    and not public.community_blocked_between(p_user, nudges.to_user_id);
$$;
revoke all on function public.nudges_sent(uuid, timestamptz) from public, anon, authenticated;

do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    ['public.get_nudges()', $a$      select jsonb_agg(jsonb_build_object('board_id', boards.board_id, 'user_id', boards.user_id, 'day', boards.day))
      from boards where boards.is_sent$a$, $b$      select jsonb_agg(jsonb_build_object('board_id', sent.board_id, 'user_id', sent.user_id, 'day', sent.day,
        'at', sent.sent_at, 'state', sent.state))
      from switch
      cross join lateral public.nudges_sent(auth.uid(), now()) sent
      where switch.is_on$b$],
    ['public.get_nudges()', $a$    'open', coalesce(($a$, $b$    'mine', (select switch.is_on from switch) and public.did_mine(auth.uid(), now()),
    'open', coalesce(($b$],
    ['public.send_nudge(uuid,text,date)', $a$    return jsonb_build_object('status', 'sent');
  end if;

$a$, $b$    return jsonb_build_object('status', 'sent');
  end if;
  if not public.did_mine(me, now()) then
    return jsonb_build_object('status', 'first');
  end if;

$b$],
    ['public.waiting_nudges(uuid,timestamptz)', $a$    and (public.week_needs_day(devices.id, nudges.for_day) or public.nudges_on_trial(nudges.from_user_id, nudges.to_user_id))$a$,
      $b$    and public.week_needs_day(devices.id, nudges.for_day)$b$],
    ['public.claim_nudges(uuid,jsonb,boolean,boolean,date,timestamptz)', $a$    left join public.profiles profiles on profiles.user_id = waiting.from_user_id
    where not waiting.told;$a$, $b$    left join public.profiles profiles on profiles.user_id = waiting.from_user_id
    join public.devices devices on devices.id = waiting.device_id
    where not waiting.told and (devices.in_app or devices.last_seen_at >= p_at - interval '10 minutes');$b$],
    ['public.nudge_blinks(uuid,timestamptz)', $a$      and nudges.to_user_id <> p_user
$a$, $b$      and nudges.to_user_id <> p_user
      and (devices.in_app or devices.last_seen_at >= p_at - interval '10 minutes')
$b$],
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$      week := null;
      continue when not is_again;$a$, $b$      week := null;
      if day is null then
        -- No check-in today, but a complete week: the day it was cheered on, while that is lit on the board, or the
        -- one that completed it.
        week := public.followed_full_week(me, person, now(), only_board);
        select cheers.for_day into day from public.cheers cheers
        where cheers.from_user_id = me and cheers.to_user_id = person and cheers.week_start = week
          and (only_board is null or cheers.board_id is null or cheers.board_id = only_board)
          and exists (
            select 1 from public.device_memberships viewers
            join public.device_memberships owners
              on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = person
            join public.devices devices on devices.id = viewers.device_id
            join public.boards boards on boards.id = devices.board_id
            join public.device_day_states states
              on states.device_id = devices.id and states.history_era = boards.active_history_era and states.is_done and states.local_date = cheers.for_day
            where viewers.user_id = me and viewers.role = 'viewer' and viewers.status = 'approved'
              and (only_board is null or devices.board_id = only_board)
          )
        order by cheers.created_at desc limit 1;
        day := coalesce(day, public.followed_goal_day(me, person, week, only_board));
        select coalesce(sum(cheers.times), 0) between 1 and coalesce(a_day - 1, 999) into is_again
        from public.cheers cheers
        where cheers.from_user_id = me and cheers.to_user_id = person and (cheers.week_start = week or cheers.for_day = day)
          and (only_board is null or cheers.board_id is null or cheers.board_id = only_board);
      end if;
      continue when not is_again;$b$],
    -- Given on another day, the cheer for a week is news again: it plays, and the phone tells of it once.
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$coalesce(a_day, 1000)), seen = false
$a$, $b$coalesce(a_day, 1000)), seen = false,
        week_start = coalesce(cheers.week_start, excluded.week_start),
        created_at = case when excluded.week_start is null then cheers.created_at else now() end,
        told = cheers.told and (excluded.week_start is null or cheers.created_at > now() - interval '20 hours')
$b$]
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if length(body) - length(replace(body, change[2], '')) <> length(change[2]) then
      raise exception '% is not the version this migration changes: %', change[1], change[2];
    end if;
    execute replace(body, change[2], change[3]);
  end loop;
end;
$$;

commit;
