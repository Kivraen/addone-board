begin;

-- Days that got lost, or a board left stuck, when a command and the board's
-- own state crossed (found by the pre-launch review, S1 to S6):
--
-- S1 A restore was refused when the receiving board had the higher revision,
--    after its old board was already detached. Restores now carry a revision
--    above both boards.
-- S2 A board that was reset and used without an account may keep its days
--    when it is added again: keep_board_days_from_app.
-- S3 "Start a new habit" was refused when a press had not reached the cloud,
--    and the board stayed 'recovering'. The reset is sent again with the
--    revision the board reports.
-- S4 A board that had been in an account before lost the days and the mode
--    from its time without one.
-- S5 Older firmware cuts a name at 63 bytes, also inside a letter, and its
--    uploads are then refused. Names are cut on a letter before they are sent.
-- S6 Of two settings changes close together only the last one was sent. They
--    are now sent together.
--
-- And a new board added in the evening started tomorrow: the habit's start was
-- worked out before the board had its time zone.
--
-- All of it works with the firmware boards have today.

-- ---------------------------------------------------------------------------
-- S1, S5: what a board can accept
-- ---------------------------------------------------------------------------

create or replace function public.clip_to_bytes(p_text text, p_max_bytes integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when octet_length(p_text) <= p_max_bytes then p_text
    else (
      select rtrim(left(p_text, letters.n))
      from generate_series(least(char_length(p_text), p_max_bytes), 0, -1) as letters(n)
      where octet_length(left(p_text, letters.n)) <= p_max_bytes
      limit 1
    )
  end;
$$;

create or replace function public.fit_command_to_board()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  -- DeviceSettingsState.name is 64 bytes with its end mark.
  max_name_bytes constant integer := 63;
  -- Room for presses the board has not sent yet.
  unsent_presses constant integer := 1000;
begin
  if jsonb_typeof(new.payload -> 'name') = 'string' then
    new.payload := jsonb_set(new.payload, '{name}', to_jsonb(public.clip_to_bytes(new.payload ->> 'name', max_name_bytes)));
  end if;

  if jsonb_typeof(new.payload #> '{settings,name}') = 'string' then
    new.payload := jsonb_set(new.payload, '{settings,name}', to_jsonb(public.clip_to_bytes(new.payload #>> '{settings,name}', max_name_bytes)));
  end if;

  if new.kind = 'restore_board_backup' then
    new.payload := jsonb_set(new.payload, '{source_snapshot_revision}', to_jsonb(
      greatest(
        coalesce((new.payload ->> 'source_snapshot_revision')::bigint, 0),
        coalesce((select devices.last_runtime_revision from public.devices devices where devices.id = new.device_id), 0)
      ) + unsent_presses
    ));
  end if;

  return new;
end;
$$;

drop trigger if exists fit_command_to_board on public.device_commands;
create trigger fit_command_to_board
before insert on public.device_commands
for each row execute function public.fit_command_to_board();

-- ---------------------------------------------------------------------------
-- S3: a history reset the board refused is sent again
-- ---------------------------------------------------------------------------

-- The board takes a reset only with the exact revision it holds. After a
-- refusal it is sent again as soon as the cloud knows another revision, or
-- with the board's next snapshot. At most ten times for one new habit.
create or replace function public.resend_refused_history_reset(p_device_id uuid, p_same_revision_too boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  max_attempts constant integer := 10;
  device public.devices;
  latest public.device_commands;
  attempts integer;
begin
  select * into device from public.devices devices where devices.id = p_device_id;

  if device.recovery_state is distinct from 'recovering' then
    return;
  end if;

  select * into latest
  from public.device_commands commands
  where commands.device_id = p_device_id
    and commands.kind in ('reset_history', 'restore_board_backup', 'factory_reset')
  order by commands.requested_at desc, commands.id desc
  limit 1;

  if latest.kind is distinct from 'reset_history'
    or latest.status <> 'failed'
    or (latest.payload ->> 'history_era')::integer is distinct from public.device_active_history_era(p_device_id)
    or (not p_same_revision_too and (latest.payload ->> 'base_revision')::bigint = device.last_runtime_revision)
  then
    return;
  end if;

  select count(*) into attempts
  from public.device_commands commands
  where commands.device_id = p_device_id
    and commands.kind = 'reset_history'
    and commands.status = 'failed'
    and commands.payload ->> 'history_era' = latest.payload ->> 'history_era';

  if attempts >= max_attempts then
    return;
  end if;

  insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key, requested_at)
  values (
    p_device_id,
    'reset_history',
    latest.payload || jsonb_build_object('base_revision', device.last_runtime_revision),
    latest.requested_by_user_id,
    format('reset-again:%s:%s:%s', p_device_id, latest.payload ->> 'history_era', attempts),
    clock_timestamp()
  )
  on conflict (request_key) do nothing;
end;
$$;

create or replace function public.history_reset_refused()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.resend_refused_history_reset(new.device_id, false);
  return null;
end;
$$;

drop trigger if exists history_reset_refused on public.device_commands;
create trigger history_reset_refused
after update of status on public.device_commands
for each row
when (new.kind = 'reset_history' and new.status = 'failed' and old.status <> 'failed')
execute function public.history_reset_refused();

create or replace function public.snapshot_after_refused_reset()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.resend_refused_history_reset(new.id, true);
  return null;
end;
$$;

drop trigger if exists snapshot_after_refused_reset on public.devices;
create trigger snapshot_after_refused_reset
after update of last_runtime_revision on public.devices
for each row
when (new.recovery_state = 'recovering')
execute function public.snapshot_after_refused_reset();

-- ---------------------------------------------------------------------------
-- S4, S6: one line in upload_device_runtime_snapshot (newest: 20261222100300)
-- and one block in queue_device_command (newest: 20260410133000)
-- ---------------------------------------------------------------------------

-- Changes one passage of a function and keeps the rest, its signature and its
-- grants. Fails when the passage is not there exactly once.
create function pg_temp.change_function(p_function regprocedure, p_old text, p_new text)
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

-- S4. awaiting_first_snapshot already says the board was just created by a
-- claim. Its era is above 1 when the device was in an account before.
select pg_temp.change_function(
  'public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)',
  'if found and active_history_era = 1 then',
  'if found then'
);

-- S6. A change the board has not picked up yet travels with the newer one. Not
-- its goal when a mode change came after it: that one carries the goal, and
-- the older goal would undo it.
select pg_temp.change_function(
  'public.queue_device_command(uuid, public.device_command_kind, jsonb, text)',
  $old$  elsif p_kind = 'apply_device_settings' then
    update$old$,
  $new$  elsif p_kind = 'apply_device_settings' then
    select
      case
        when normalized_payload ? 'weekly_target'
          or exists (
            select 1
            from public.device_commands modes
            where modes.device_id = p_device_id
              and modes.kind = 'apply_board_recipe'
              and modes.requested_at >= waiting.requested_at
          )
          then waiting.payload - 'weekly_target' - 'weekly_target_effective_week_start'
        else waiting.payload
      end || normalized_payload
    into normalized_payload
    from public.device_commands waiting
    where waiting.device_id = p_device_id
      and waiting.status = 'queued'
      and waiting.kind = 'apply_device_settings'
    order by waiting.requested_at desc
    limit 1;
    normalized_payload := coalesce(normalized_payload, p_payload, '{}'::jsonb);

    update$new$
);

-- ---------------------------------------------------------------------------
-- A new board starts on its own day, not on the day in UTC
-- ---------------------------------------------------------------------------

create or replace function public.new_board_starts_on_its_own_day()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.board_habit_eras eras
  set habit_started_on_local = public.logical_local_date_for_timestamp(eras.started_at, new.timezone, new.day_reset_time)
  from public.boards boards
  where boards.id = new.board_id
    and boards.awaiting_first_snapshot
    and eras.board_id = boards.id
    and eras.history_era = boards.active_history_era;
  return null;
end;
$$;

revoke all on function public.new_board_starts_on_its_own_day() from public, anon, authenticated;

drop trigger if exists new_board_starts_on_its_own_day on public.devices;
create trigger new_board_starts_on_its_own_day
after update of timezone, day_reset_time on public.devices
for each row
when (new.timezone is distinct from old.timezone or new.day_reset_time is distinct from old.day_reset_time)
execute function public.new_board_starts_on_its_own_day();

-- ---------------------------------------------------------------------------
-- S2: keep the days a board collected without an account
-- ---------------------------------------------------------------------------

-- For a board that was reset, used without an account and added to the same
-- account again. The claim leaves it 'recovering', waiting for the owner:
-- bring the earlier days back (a restore), or this. The earlier days stay as
-- the previous habit; the board's own days are the new one, from the day it
-- began on its own.
create or replace function public.keep_board_days_from_app(p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  previous_era public.board_habit_eras;
  own_settings jsonb;
  own_today date;
  own_start date;
  next_era integer;
  next_start date;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can choose which days this board keeps.';
  end if;

  select * into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if target_device.board_id is null
    or target_device.recovery_state is distinct from 'recovering'
    or exists (
      select 1
      from public.device_commands commands
      where commands.device_id = p_device_id
        and commands.kind in ('restore_board_backup', 'reset_history')
        and commands.status in ('queued', 'delivered')
    )
  then
    raise exception 'This board is not waiting for a restore.';
  end if;

  -- What the board said about itself since it was added again. It names its
  -- start only until the first snapshot is accepted.
  select snapshots.settings, snapshots.current_week_start + snapshots.today_row
  into own_settings, own_today
  from public.device_runtime_snapshots snapshots
  where snapshots.device_id = p_device_id
    and snapshots.settings ? 'local_start_date'
    and snapshots.created_at >= coalesce(target_device.last_factory_reset_at, '-infinity')
  order by snapshots.created_at desc
  limit 1;

  begin
    own_start := (own_settings ->> 'local_start_date')::date;
  exception when others then
    own_start := null;
  end;

  own_today := coalesce(
    own_today,
    public.logical_local_date_for_timestamp(now(), target_device.timezone, target_device.day_reset_time)
  );
  -- The day log holds 168 days.
  next_start := least(greatest(coalesce(own_start, own_today), own_today - 167), own_today);

  select * into previous_era
  from public.board_habit_eras eras
  where eras.board_id = target_device.board_id
    and eras.history_era = public.device_active_history_era(p_device_id);

  update public.boards boards
  set
    active_history_era = boards.active_history_era + 1,
    history_era_started_at = now()
  where boards.id = target_device.board_id
  returning boards.active_history_era into next_era;

  update public.board_habit_eras eras
  set ended_at = now()
  where eras.board_id = target_device.board_id
    and eras.ended_at is null;

  insert into public.board_habit_eras (
    board_id, history_era, habit_name, daily_minimum, weekly_target, started_at, habit_started_on_local, recipe
  )
  values (
    target_device.board_id,
    next_era,
    coalesce(previous_era.habit_name, target_device.name, 'Habit Name'),
    previous_era.daily_minimum,
    greatest(1, least(coalesce((own_settings ->> 'weekly_target')::integer, target_device.weekly_target, 1), 7)),
    now(),
    next_start,
    coalesce(public.board_recipe_for_id(own_settings #>> '{recipe,id}'), previous_era.recipe, public.default_board_recipe())
  )
  on conflict (board_id, history_era) do update
  set
    habit_name = excluded.habit_name,
    daily_minimum = excluded.daily_minimum,
    weekly_target = excluded.weekly_target,
    started_at = excluded.started_at,
    ended_at = null,
    habit_started_on_local = excluded.habit_started_on_local,
    recipe = excluded.recipe;

  update public.devices devices
  set recovery_state = 'ready'
  where devices.id = p_device_id;

  -- The days themselves come with the board's next snapshot.
  perform public.queue_device_command(p_device_id => p_device_id, p_kind => 'request_runtime_snapshot');

  return jsonb_build_object('history_era', next_era, 'habit_started_on_local', next_start);
end;
$$;

revoke all on function public.keep_board_days_from_app(uuid) from public, anon, authenticated;
grant execute on function public.keep_board_days_from_app(uuid) to authenticated;

revoke all on function public.clip_to_bytes(text, integer) from public, anon, authenticated;
revoke all on function public.fit_command_to_board() from public, anon, authenticated;
revoke all on function public.resend_refused_history_reset(uuid, boolean) from public, anon, authenticated;
revoke all on function public.history_reset_refused() from public, anon, authenticated;
revoke all on function public.snapshot_after_refused_reset() from public, anon, authenticated;

commit;
