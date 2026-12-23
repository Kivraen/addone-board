begin;

-- Faults from the second opinion before the release (Astra 6.3 and the
-- pre-launch review, 2026-12-23):
--
-- E1 The first snapshot of a board updated from 1.x to 2.0 cleared saved days
--    from before its grid. The old firmware kept 147 days, the day log holds
--    168, and the board can only say "not done" for the ones it never had.
-- E2 A pending share-code request became a community follow when the owner
--    showed or approved a board. A community follower's hidden boards can be
--    seen by the person followed, and the requester never agreed to that.
-- E3 A habit moved to another board kept its number there. The other board had
--    days of its own under the same number: a second try of a missed move
--    restored those, and the habit's followers could read them. It also took
--    the other board's name and colors.
-- E4 A new habit whose confirmation got lost was started twice, and the first
--    press on it was gone.
--
-- All of it works with the firmware boards have today.

-- Changes one passage of a function and keeps the rest, its signature and its
-- grants. Fails when the passage is not there exactly once.
create or replace function pg_temp.change_function(p_function regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) / length(p_old) <> 1 then
    raise exception '% is not the version this migration changes.', p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

-- ---------------------------------------------------------------------------
-- E1
-- ---------------------------------------------------------------------------

create or replace function public.day_log_says_done(p_day_log jsonb, p_date date)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce((
    select (get_byte(decode(p_day_log ->> 'bits', 'hex'), age.days / 8) & (1 << (age.days % 8))) <> 0
    from (select (p_day_log ->> 'end')::date - p_date as days) age
    where age.days between 0 and 167
  ), false);
$$;

-- Saved done days that a day log clears without anyone having asked for it:
-- older than the grid, not done in the board's previous day log either, and
-- not cleared in the app.
create or replace function public.days_the_board_never_had(
  p_device_id uuid,
  p_history_era integer,
  p_revision bigint,
  p_grid_start date,
  p_day_log jsonb
)
returns date[]
language sql
stable
security definer
set search_path = public
as $$
  with previous as (
    select snapshots.day_log
    from public.device_runtime_snapshots snapshots
    where snapshots.device_id = p_device_id
      and snapshots.history_era = p_history_era
      and snapshots.revision < p_revision
    order by snapshots.revision desc
    limit 1
  ),
  saved as (
    select states.local_date
    from public.device_day_states states
    where states.device_id = p_device_id
      and states.history_era = p_history_era
      and states.is_done
      and states.local_date < p_grid_start
      and states.local_date >= (p_day_log ->> 'end')::date - 167
      and not public.day_log_says_done(p_day_log, states.local_date)
  )
  select coalesce(array_agg(saved.local_date), '{}'::date[])
  from saved
  where not coalesce((select public.day_log_says_done(previous.day_log, saved.local_date) from previous), false)
    and (
      select (updates.value ->> 'is_done')::boolean
      from public.device_commands drafts
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(drafts.payload -> 'updates') = 'array' then drafts.payload -> 'updates' else '[]'::jsonb end
      ) as updates(value)
      where drafts.device_id = p_device_id
        and drafts.kind = 'apply_history_draft'
        and drafts.status not in ('failed', 'cancelled')
        and updates.value ->> 'local_date' = to_char(saved.local_date, 'YYYY-MM-DD')
      order by drafts.requested_at desc
      limit 1
    ) is distinct from false;
$$;

revoke all on function public.days_the_board_never_had(uuid, integer, bigint, date, jsonb) from public, anon, authenticated;
revoke all on function public.day_log_says_done(jsonb, date) from public, anon, authenticated;

select pg_temp.change_function(
  'public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)',
  $old$  day_log_bytes bytea;
$old$,
  $new$  day_log_bytes bytea;
  kept_days date[];
$new$
);

select pg_temp.change_function(
  'public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)',
  $old$    delete from public.device_day_states states
    where states.device_id = authenticated_device.id
      and states.history_era = active_history_era
      and states.local_date between day_log_end - 167 and greatest(day_log_end, p_current_week_start + 6);
$old$,
  $new$    -- Except done days from before the board's grid that it never had.
    kept_days := public.days_the_board_never_had(
      authenticated_device.id, active_history_era, p_revision, p_current_week_start - 140, normalized_day_log
    );

    delete from public.device_day_states states
    where states.device_id = authenticated_device.id
      and states.history_era = active_history_era
      and states.local_date between day_log_end - 167 and greatest(day_log_end, p_current_week_start + 6)
      and states.local_date <> all (kept_days);
$new$
);

select pg_temp.change_function(
  'public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)',
  $old$    where day_log_end - offsets.bit_index <= latest_board_day;
$old$,
  $new$    where day_log_end - offsets.bit_index <= latest_board_day
      and day_log_end - offsets.bit_index <> all (kept_days);
$new$
);

-- ---------------------------------------------------------------------------
-- E2
-- ---------------------------------------------------------------------------

-- A share-code request asks for one board. It is answered by the owner, and
-- with that board only.
select pg_temp.change_function(
  'public.community_grant_board_to_pending_requesters(uuid, uuid)',
  $old$    where requests.owner_user_id = p_owner_user_id
      and profiles.community_status$old$,
  $new$    where requests.owner_user_id = p_owner_user_id
      and requests.legacy_board_id is null
      and profiles.community_status$new$
);

select pg_temp.change_function(
  'public.approve_follow_request(uuid)',
  'eligible := requester_profile.community_joined_at is not null or not settings.require_joined_follower;',
  'eligible := request_row.legacy_board_id is null
    and (requester_profile.community_joined_at is not null or not settings.require_joined_follower);'
);

-- A request whose board is gone goes too: without the board it would read as
-- a request to follow the person.
alter table public.follow_requests
  drop constraint follow_requests_legacy_board_id_fkey,
  add constraint follow_requests_legacy_board_id_fkey
    foreign key (legacy_board_id) references public.boards(id) on delete cascade;

select pg_temp.change_function(
  'public.community_device_board_changed()',
  $old$    update public.follow_requests requests
    set legacy_board_id = null
    where$old$,
  $new$    delete from public.follow_requests requests
    where$new$
);

-- ---------------------------------------------------------------------------
-- E3
-- ---------------------------------------------------------------------------

-- Gives a board's habits numbers that the receiving device has never used, and
-- takes their days along. Nothing changes when the device carries the board
-- already, or when the board comes back to its device and nothing was in
-- between. Call it before the device gets the board.
create or replace function public.move_board_days_to_device(p_board_id uuid, p_device_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  carried_board_id uuid;
  from_device_id uuid;
  highest_here integer;
  highest_of_board integer;
  shift integer;
begin
  select devices.board_id into carried_board_id
  from public.devices devices
  where devices.id = p_device_id;

  if carried_board_id = p_board_id then
    return;
  end if;

  -- Where the days are: the device that carries the board, else the last one
  -- that did.
  select devices.id into from_device_id
  from public.devices devices
  where devices.board_id = p_board_id
  order by greatest(devices.last_snapshot_at, devices.last_seen_at, devices.last_sync_at) desc nulls last, devices.updated_at desc
  limit 1;

  if from_device_id is null then
    select backups.source_device_id into from_device_id
    from public.board_backups backups
    where backups.board_id = p_board_id
      and backups.source_device_id is not null
    order by backups.backed_up_at desc
    limit 1;
  end if;

  highest_here := greatest(
    public.next_device_history_era(p_device_id) - 1,
    (select max(eras.history_era) from public.board_habit_eras eras where eras.board_id = carried_board_id)
  );

  select greatest(boards.active_history_era, (
    select max(eras.history_era) from public.board_habit_eras eras where eras.board_id = p_board_id
  ))
  into highest_of_board
  from public.boards boards
  where boards.id = p_board_id;

  if from_device_id = p_device_id and highest_here <= highest_of_board then
    return;
  end if;

  -- Above every number of the board too, so no two rows meet on the way.
  shift := greatest(highest_here, highest_of_board);

  update public.device_day_states states
  set device_id = p_device_id,
      history_era = states.history_era + shift
  where states.device_id = from_device_id
    and states.history_era in (
      select eras.history_era from public.board_habit_eras eras where eras.board_id = p_board_id
    );

  update public.board_weekly_target_changes changes
  set history_era = changes.history_era + shift
  where changes.board_id = p_board_id;

  update public.board_backups backups
  set history_era = backups.history_era + shift
  where backups.board_id = p_board_id;

  update public.board_habit_eras eras
  set history_era = eras.history_era + shift
  where eras.board_id = p_board_id;

  update public.boards boards
  set active_history_era = boards.active_history_era + shift
  where boards.id = p_board_id;
end;
$$;

revoke all on function public.move_board_days_to_device(uuid, uuid) from public, anon, authenticated;

-- "Move a habit". Its days are on the receiving device from here on, so a
-- second try after a refused or missed one finds the same days.
select pg_temp.change_function(
  'public.restore_owned_board_to_device_from_app(uuid, uuid, uuid)',
  $old$  select coalesce(array_agg(devices.id), '{}'::uuid[])
  into source_device_ids$old$,
  $new$  if is_replacement_restore then
    perform public.move_board_days_to_device(source_board.id, target_device.id);

    select * into source_board from public.boards boards where boards.id = source_board.id;

    select * into source_habit_era
    from public.board_habit_eras eras
    where eras.board_id = source_board.id
      and eras.history_era = source_board.active_history_era;
  end if;

  select coalesce(array_agg(devices.id), '{}'::uuid[])
  into source_device_ids$new$
);

select pg_temp.change_function(
  'public.restore_owned_board_to_device_from_app(uuid, uuid, uuid)',
  'on states.device_id = source_truth_device.id',
  'on states.device_id = target_device.id'
);

select pg_temp.change_function(
  'public.restore_owned_board_to_device_from_app(uuid, uuid, uuid)',
  $old$board_day_log_from_states(
    source_truth_device.id,$old$,
  $new$board_day_log_from_states(
    target_device.id,$new$
);

-- The habit's start as saved. Not limited by the day the device last reported:
-- a device that was off for weeks would pull the start back to then.
select pg_temp.change_function(
  'public.restore_owned_board_to_device_from_app(uuid, uuid, uuid)',
  'public.board_habit_era_anchor_date(source_board.id',
  'public.board_habit_era_start_date(source_board.id'
);

select pg_temp.change_function(
  'public.restore_board_backup_to_device(uuid, uuid, uuid)',
  $old$  select *
  into target_habit_era
  from public.board_habit_eras eras$old$,
  $new$  perform public.move_board_days_to_device(target_backup.board_id, target_device.id);
  select * into target_backup from public.board_backups backups where backups.id = p_backup_id;

  select *
  into target_habit_era
  from public.board_habit_eras eras$new$
);

select pg_temp.change_function(
  'public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date, jsonb)',
  $old$  select *
  into target_habit_era
  from public.board_habit_eras eras$old$,
  $new$  perform public.move_board_days_to_device(target_board.id, target_device.id);
  select * into target_board from public.boards boards where boards.id = p_board_id;

  select *
  into target_habit_era
  from public.board_habit_eras eras$new$
);

-- Until the device has taken the habit over it still reports its own name,
-- goal and look. They are not the habit's.
select pg_temp.change_function(
  'public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)',
  $old$  update public.devices devices
  set
    name = coalesce(next_name, devices.name),$old$,
  $new$  if not should_commit_history then
    next_name := null;
    next_weekly_target := null;
    next_palette_preset := null;
    next_palette_custom := null;
    next_reward_enabled := null;
    next_reward_type := null;
    next_reward_trigger := null;
    next_brightness := null;
    next_ambient_auto := null;
  end if;

  update public.devices devices
  set
    name = coalesce(next_name, devices.name),$new$
);

-- The same for the days it reports. Only its owner reads those.
-- The device keeps the revision of the last restore it applied: commands are
-- deleted after a week, snapshots stay longer.
alter table public.devices add column if not exists took_over_at_revision bigint;

comment on column public.devices.took_over_at_revision is
  'The revision of the last restore this device applied. Its own days from before have this revision or a lower one. Null: none since it got its board or was reset.';

create or replace function public.device_applied_a_restore()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.devices devices
  set took_over_at_revision = (new.payload ->> 'source_snapshot_revision')::bigint
  where devices.id = new.device_id;
  return null;
end;
$$;

create trigger device_applied_a_restore
after update of status on public.device_commands
for each row
when (new.kind = 'restore_board_backup' and new.status = 'applied' and old.status <> 'applied')
execute function public.device_applied_a_restore();

create or replace function public.device_starts_over()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.took_over_at_revision := null;
  return new;
end;
$$;

create trigger device_starts_over
before update of board_id, last_factory_reset_at on public.devices
for each row
when (new.board_id is distinct from old.board_id or new.last_factory_reset_at is distinct from old.last_factory_reset_at)
execute function public.device_starts_over();

revoke all on function public.device_applied_a_restore() from public, anon, authenticated;
revoke all on function public.device_starts_over() from public, anon, authenticated;

create or replace function public.snapshot_is_of_carried_board(p_device_id uuid, p_revision bigint, p_created_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select devices.carries_board_since is null
    or (
      devices.recovery_state is distinct from 'recovering'
      and p_created_at >= devices.carries_board_since
      and p_revision > coalesce(devices.took_over_at_revision, -1)
    )
  from public.devices devices
  where devices.id = p_device_id;
$$;

-- The same limit for the board card.
select pg_temp.change_function(
  'public.community_board_card_rows(uuid[])',
  $old$      and snapshots.revision > coalesce((
        select (restores.payload ->> 'source_snapshot_revision')::bigint
        from public.device_commands restores
        where restores.device_id = carrier.id
          and restores.kind = 'restore_board_backup'
          -- One that will never be applied leaves the board 'recovering', and
          -- must not hide it for good once the owner chose otherwise.
          and restores.status not in ('failed', 'cancelled')
          and restores.requested_at >= coalesce(greatest(carrier.last_factory_reset_at, carrier.carries_board_since), '-infinity'::timestamptz)
        order by restores.requested_at desc
        limit 1
      ), -1)$old$,
  '      and snapshots.revision > coalesce(carrier.took_over_at_revision, -1)'
);

-- Row security calls it as the person who reads.
revoke all on function public.snapshot_is_of_carried_board(uuid, bigint, timestamptz) from public, anon;
grant execute on function public.snapshot_is_of_carried_board(uuid, bigint, timestamptz) to authenticated;

alter policy device_runtime_snapshots_select_for_members on public.device_runtime_snapshots
using (
  public.is_device_member(device_id)
  and (
    public.device_current_truth_boundary(device_id) is null
    or greatest(created_at, coalesce(generated_at, created_at)) >= public.device_current_truth_boundary(device_id)
  )
  and (
    public.is_device_owner(device_id)
    or public.snapshot_is_of_carried_board(device_id, revision, created_at)
  )
);

-- ---------------------------------------------------------------------------
-- E4
-- ---------------------------------------------------------------------------

-- True when a board's newest snapshot shows the new habit: its name, and no
-- done day from before the day it was asked for. The reset ran and its answer
-- got lost, or there is nothing left to clear.
create or replace function public.board_shows_new_habit(p_device_id uuid, p_reset public.device_commands)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select newest.settings ->> 'name' is not distinct from p_reset.payload ->> 'name'
      and not exists (
        select 1
        from jsonb_array_elements(newest.board_days) with ordinality as weeks(days, week_number)
        cross join lateral jsonb_array_elements(weeks.days) with ordinality as cells(done, day_number)
        where cells.done = 'true'::jsonb
          and newest.current_week_start - (weeks.week_number::integer - 1) * 7 + cells.day_number::integer - 1 < asked.day
      )
      and not exists (
        select 1
        from generate_series(asked.day - 168, asked.day - 1, interval '1 day') as earlier(day)
        where public.day_log_says_done(newest.day_log, earlier.day::date)
      )
    from (
      select snapshots.*
      from public.device_runtime_snapshots snapshots
      where snapshots.device_id = p_device_id
      order by snapshots.revision desc
      limit 1
    ) newest
    cross join (
      select public.logical_local_date_for_timestamp(p_reset.requested_at, devices.timezone, devices.day_reset_time) as day
      from public.devices devices
      where devices.id = p_device_id
    ) asked
    where newest.created_at >= p_reset.requested_at
  ), false);
$$;

revoke all on function public.board_shows_new_habit(uuid, public.device_commands) from public, anon, authenticated;

select pg_temp.change_function(
  'public.resend_refused_history_reset(uuid, boolean)',
  '  select count(*) into attempts',
  $new$  if public.board_shows_new_habit(p_device_id, latest) then
    update public.devices devices
    set recovery_state = 'ready'
    where devices.id = p_device_id;

    -- What it reported while it was waiting is not saved yet.
    insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
    values (p_device_id, 'request_runtime_snapshot', '{}'::jsonb, latest.requested_by_user_id, format('after-lost-answer:%s', latest.id))
    on conflict (request_key) do nothing;
    return;
  end if;

  select count(*) into attempts$new$
);

commit;
