-- A cheer is only for a check-in of today. Until now a completed week could be cheered too, on every day until it was
-- over, also when nothing was done that day (the maintainer, 2026-12-31).
--
-- A check-in of today can still be the first cheer for a completed week: `week_start` keeps saying so.
-- Goes with the function send-notifications of the same day, which no longer offers a cheer for a completed week.
-- Apps before this change still show the button for one: the server sends nothing, and they say that it can't be cheered now.
--
-- Way back: open_cheer from 20261231140000 and cheer_people as it was before (the two texts below, swapped).
-- followed_full_week and followed_goal_day stay for that.

begin;
set local lock_timeout = '5s';

do $migration$
declare
  change record;
  body text;
begin
  for change in
    select * from (values
      ('public.open_cheer(uuid, uuid, timestamptz, uuid)',
$was$  for_day := public.followed_checked_in(p_from, p_to, p_at, p_board);
$was$,
$now$  for_day := public.followed_checked_in(p_from, p_to, p_at, p_board);
  -- Only what they did today, also in a completed week.
  if for_day is null then
    return;
  end if;
$now$),
      ('public.open_cheer(uuid, uuid, timestamptz, uuid)',
$was$  if week_start is not null and (for_day is null or for_day < week or for_day > week + 6) then
    for_day := public.followed_goal_day(p_from, p_to, week, p_board);
  end if;
$was$,
$now$  -- Another of their boards is already in the next week.
  if for_day not between week and week + 6 then
    week_start := null;
  end if;
$now$),
      ('public.cheer_people(uuid[], date[], uuid[], integer, integer)',
$was$      if day is null then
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
$was$,
$now$$now$)
    ) as changes (name, was, becomes)
  loop
    body := pg_get_functiondef(change.name::regprocedure);
    if length(body) - length(replace(body, change.was, '')) <> length(change.was) then
      raise exception '% is not the version this migration changes.', change.name;
    end if;
    execute replace(body, change.was, change.becomes);
  end loop;
end;
$migration$;

commit;
