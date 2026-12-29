begin;
set local lock_timeout = '5s';

-- A nudge can be sent at any hour (the maintainer, 2026-12-28): the board only blinks,
-- without a sound. The phone still hears of it by day only (claim_notifications).

-- The day a board can be nudged for: today, when the week needs every day that
-- is left. Not before Wednesday.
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
    -- A press that hasn't reached us would make this a false alarm.
    and (devices.in_app or devices.last_seen_at >= p_at - interval '10 minutes')
    -- In use at all.
    and exists (
      select 1 from public.device_day_states states
      where states.device_id = devices.id and states.history_era = boards.active_history_era
        and states.is_done and states.local_date >= dates.today - 14
    );
$$;

-- As nudge_day, for people who try it: any day that isn't done.
create or replace function public.nudge_trial_day(p_device_id uuid, p_at timestamptz)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select public.board_open_day(devices.id, p_at)
  from public.devices devices
  where devices.id = p_device_id
    and (devices.in_app or devices.last_seen_at >= p_at - interval '10 minutes')
    -- On a board that never had a day the first press only ends its welcome.
    and exists (select 1 from public.device_day_states states where states.device_id = devices.id and states.is_done);
$$;

commit;
