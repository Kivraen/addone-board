-- Everyone shows every board its owner shows, also one without a lit day, and
-- puts the latest check-in first (the maintainer, 2026-12-27). Until now a new board
-- was missing until its first day was lit, and the order went by the last
-- report. A board reports every night and when it reconnects, so one that
-- nobody presses stayed near the top.
--
--   * boards.last_check_in_at: the hour of the last check-in. A board without
--     one counts from when it was added, or its habit was started anew.
--   * Everyone sorts and pages by it, and a board leaves 21 weeks after it
--     (community_settings.everyone_active_within): by then every light is out.
--   * A board that has never reported has nothing to draw and stays out.
--   * is_new: the board was added in the last 7 days, for a small mark in
--     Everyone and in its search.
--
-- Installed apps keep working: they get this hour as last_activity_at, send it
-- back as the place in the list, and skip is_new. Everywhere else
-- last_activity_at is still the last report.
--
-- Way back: board_has_lit_day and boards_public_activity_idx again
-- (20261222200000, 20261215102000), then drop list_community_boards and
-- search_community_boards, create them from 20261222200000 (with the change of
-- 20261226120100) and 20261223140000 and grant them as before, then the
-- trigger function from 20261215102000. The columns can stay.

begin;

alter table public.boards
  add column last_check_in_on date,
  add column last_check_in_at timestamptz not null default date_trunc('hour', now(), 'UTC');

comment on column public.boards.last_check_in_on is
  'The newest lit day of the habit on the board; null without one.';
comment on column public.boards.last_check_in_at is
  'The UTC hour (rounded down, server time) in which last_check_in_on arrived; without a lit day, when the board was added or its habit started. Everyone sorts and pages by it.';

create function public.board_newest_lit_day(p_device_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select max(states.local_date)
  from public.device_day_states states
  where states.device_id = p_device_id
    and states.history_era = coalesce(public.device_active_history_era(p_device_id), 1)
    and states.is_done;
$$;

revoke all on function public.board_newest_lit_day(uuid) from public, anon, authenticated;

-- What is known today. The day is known, its hour isn't: the end of that day,
-- or the last report if that was earlier.
update public.boards boards
set last_check_in_on = lit.newest,
    last_check_in_at = greatest(
      date_trunc('hour', greatest(boards.created_at, boards.history_era_started_at), 'UTC'),
      least(boards.last_activity_at, (lit.newest + 1)::timestamp at time zone 'UTC')
    )
from (
  select distinct on (devices.board_id) devices.board_id, public.board_newest_lit_day(devices.id) as newest
  from public.devices devices
  where devices.board_id is not null
  order by devices.board_id, coalesce(devices.last_snapshot_at, devices.last_seen_at) desc nulls last, devices.id
) lit
where lit.board_id = boards.id
  and lit.newest is not null;

update public.boards boards
set last_check_in_at = date_trunc('hour', greatest(boards.created_at, boards.history_era_started_at), 'UTC')
where boards.last_check_in_on is null;

create or replace function public.community_board_activity_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  this_hour timestamptz := date_trunc('hour', now(), 'UTC');
  newest date;
begin
  -- N1/N5: server time rounded down to the hour; a write only when the
  -- hour moved on.
  update public.boards boards
  set last_activity_at = this_hour
  where boards.id = new.board_id
    and boards.last_activity_at < this_hour;

  -- A board that is being restored doesn't have its days yet.
  if new.recovery_state = 'recovering' then
    return null;
  end if;

  -- A report without a newer lit day is no check-in. A day taken back counts no more.
  newest := public.board_newest_lit_day(new.id);
  update public.boards boards
  set last_check_in_on = newest,
      last_check_in_at = case
        when newest > coalesce(boards.last_check_in_on, '-infinity'::date) then this_hour
        else greatest(
          date_trunc('hour', greatest(boards.created_at, boards.history_era_started_at), 'UTC'),
          case when newest is not null then least(boards.last_check_in_at, (newest + 1)::timestamp at time zone 'UTC') end
        )
      end
  where boards.id = new.board_id
    and (
      boards.last_check_in_on is distinct from newest
      -- A new habit after one without a lit day.
      or boards.last_check_in_at < date_trunc('hour', greatest(boards.created_at, boards.history_era_started_at), 'UTC')
    );

  return null;
end;
$$;

create or replace function pg_temp.change_everyone(p_old text, p_new text, p_times integer)
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef('public.list_community_boards(timestamptz, uuid)'::regprocedure);
begin
  if (length(body) - length(replace(body, p_old, ''))) / length(p_old) <> p_times then
    raise exception 'list_community_boards is not the version this migration changes: %', p_old;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

create function public.board_has_reported(p_board_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.community_board_card_rows(array[p_board_id]) rows where rows.board_days is not null
  );
$$;

revoke all on function public.board_has_reported(uuid) from public, anon, authenticated;

select pg_temp.change_everyone('public.board_has_lit_day(boards.id)', 'public.board_has_reported(boards.id)', 2);
select pg_temp.change_everyone('boards.last_activity_at', 'boards.last_check_in_at', 4);
select pg_temp.change_everyone('rows.last_activity_at', 'listed.last_check_in_at', 2);
select pg_temp.change_everyone(
  $old$    on profiles.user_id = rows.owner_user_id
$old$,
  $new$    on profiles.user_id = rows.owner_user_id
  join public.boards listed
    on listed.id = rows.board_id
$new$,
  1
);

drop function public.board_has_lit_day(uuid);

-- A function can't get another column in place. The new one is granted to
-- exactly those who had the old one, whether the community is on or off.
do $$
declare
  target text;
  body text;
  grants aclitem[];
  given record;
begin
  foreach target in array array['public.list_community_boards(timestamptz, uuid)', 'public.search_community_boards(text)'] loop
    body := pg_get_functiondef(target::regprocedure);
    if (length(body) - length(replace(body, 'anchor_date date)', ''))) <> length('anchor_date date)')
      or (length(body) - length(replace(body, E'rows.anchor_date\n', ''))) <> length(E'rows.anchor_date\n')
    then
      raise exception '% is not the version this migration changes.', target;
    end if;
    body := replace(body, 'anchor_date date)', 'anchor_date date, is_new boolean)');
    body := replace(body, E'rows.anchor_date\n', E'rows.anchor_date,\n    (select added.created_at > now() - interval ''7 days'' from public.boards added where added.id = rows.board_id)\n');
    select coalesce(procs.proacl, acldefault('f', procs.proowner)) into grants from pg_proc procs where procs.oid = target::regprocedure;

    execute format('drop function %s', target);
    execute body;
    execute format('revoke all on function %s from public, anon, authenticated, service_role', target);
    for given in select * from aclexplode(grants) loop
      execute format('grant execute on function %s to %s', target,
        case when given.grantee = 0 then 'public' else given.grantee::regrole::text end);
    end loop;
  end loop;
end;
$$;

create index boards_public_check_in_idx
  on public.boards (last_check_in_at, id)
  where visibility = 'public' and archived_at is null;
drop index public.boards_public_activity_idx;

commit;
