-- Board modes, follow-ups part 3: history by date, start date, setup.
--
-- * queue_board_recipe_for_device(device, new_request) (service role): one
--   apply_board_recipe with the habit's recipe and anchor (clamped to the
--   board's today) for a board with a recipe engine; null otherwise. A
--   waiting one is cancelled. new_request gives a fresh request key.
-- * apply_history_draft_from_app (same signature and grants): when the
--   habit is Simple, p_updates are dated days [{local_date, is_done}] for any
--   date from the habit's start to the board's today, at most 167 days back;
--   week_targets are not stored or sent (an old app's goal row is left out;
--   a draft with only week_targets is refused). Weekly goal and old apps:
--   unchanged.
-- * set_active_habit_start_date_from_app (same signature and grants): a
--   moved start queues apply_board_recipe with the new anchor at once; the
--   answer adds recipe_command_id (null for a board without a recipe engine).
-- * complete_device_onboarding_session (same signature and grants): the
--   board gets its habit's recipe and anchor when setup finishes.

begin;

create or replace function public.queue_board_recipe_for_device(p_device_id uuid, p_new_request boolean default false)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  active_history_era integer;
  era_recipe jsonb;
  era_requested_at timestamptz;
  anchor date;
  week_start date;
  v_request_key text;
  v_command_id uuid;
begin
  select devices.*
  into target_device
  from public.devices devices
  where devices.id = p_device_id;

  if not found
    or target_device.board_id is null
    or coalesce(target_device.recipe_engine, 0) < 1
    or target_device.account_removal_state <> 'active'
  then
    return null;
  end if;

  active_history_era := coalesce(public.device_active_history_era(p_device_id), 1);

  if p_new_request then
    update public.board_habit_eras eras
    set recipe_requested_at = clock_timestamp()
    where eras.board_id = target_device.board_id
      and eras.history_era = active_history_era;
  end if;

  select eras.recipe, eras.recipe_requested_at
  into era_recipe, era_requested_at
  from public.board_habit_eras eras
  where eras.board_id = target_device.board_id
    and eras.history_era = active_history_era;

  if not found then
    return null;
  end if;

  anchor := public.board_habit_era_anchor_date(target_device.board_id, active_history_era, target_device.id);
  week_start := coalesce(
    (
      select snapshots.current_week_start
      from public.device_runtime_snapshots snapshots
      where snapshots.device_id = target_device.id
      order by snapshots.revision desc, snapshots.created_at desc
      limit 1
    ),
    public.history_week_start(
      public.logical_local_date_for_timestamp(now(), target_device.timezone, target_device.day_reset_time),
      target_device.week_start
    )
  );
  -- Keyed on the stored start, not the clamped anchor (third review).
  v_request_key := public.board_recipe_request_key(
    target_device.id,
    active_history_era,
    era_recipe ->> 'id',
    public.board_habit_era_start_date(target_device.board_id, active_history_era, target_device.id),
    era_requested_at,
    anchor < public.board_habit_era_start_date(target_device.board_id, active_history_era, target_device.id)
  );

  -- A newer request replaces one the board has not picked up yet.
  update public.device_commands commands
  set
    status = 'cancelled',
    last_error = 'Superseded by a newer recipe request.'
  where commands.device_id = target_device.id
    and commands.status = 'queued'
    and commands.kind = 'apply_board_recipe'
    and commands.request_key is distinct from v_request_key;

  insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
  values (
    target_device.id,
    'apply_board_recipe',
    jsonb_build_object(
      'recipe', era_recipe,
      'anchor_date', anchor,
      'weekly_target', greatest(1, least(coalesce(target_device.weekly_target, 1), 7)),
      'effective_week_start', week_start,
      'base_revision', greatest(coalesce(target_device.last_runtime_revision, 0), 0)
    ),
    auth.uid(),
    v_request_key
  )
  on conflict (request_key) do nothing;

  select commands.id
  into v_command_id
  from public.device_commands commands
  where commands.request_key = v_request_key;

  return v_command_id;
end;
$$;

revoke all on function public.queue_board_recipe_for_device(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.queue_board_recipe_for_device(uuid, boolean) to service_role;

create or replace function public.apply_history_draft_from_app(p_device_id uuid, p_updates jsonb, p_base_revision bigint, p_draft_id uuid DEFAULT gen_random_uuid(), p_current_week_start date DEFAULT NULL::date, p_week_targets jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  active_history_era integer;
  current_era_weekly_target integer;
  has_updates boolean;
  normalized_updates jsonb := coalesce(p_updates, '[]'::jsonb);
  normalized_week_targets jsonb := p_week_targets;
  queued_command public.device_commands;
  target_device public.devices;
  update_entry jsonb;
  -- Board modes.
  draft_device public.devices;
  draft_era integer;
  draft_recipe_id text;
  draft_anchor date;
  draft_today date;
  draft_date date;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can edit device history from the app.';
  end if;

  if p_base_revision is null or p_base_revision < 0 then
    raise exception 'A valid base revision is required.';
  end if;

  if jsonb_typeof(normalized_updates) <> 'array' then
    raise exception 'History draft updates must be an array.';
  end if;

  has_updates := jsonb_array_length(normalized_updates) > 0;

  if normalized_week_targets is not null then
    if p_current_week_start is null then
      raise exception 'current_week_start is required when week_targets are provided.';
    end if;

    if not public.week_targets_json_is_valid(normalized_week_targets) then
      raise exception 'week_targets must be a 21-entry array of weekly targets between 1 and 7.';
    end if;
  end if;

  -- Board modes: a Simple habit has no goals. Its draft is dated days only;
  -- week_targets from an old app are left out (not stored, not sent).
  select devices.*
  into draft_device
  from public.devices devices
  where devices.id = p_device_id;

  draft_era := coalesce(public.device_active_history_era(p_device_id), 1);

  select eras.recipe ->> 'id'
  into draft_recipe_id
  from public.board_habit_eras eras
  where eras.board_id = draft_device.board_id
    and eras.history_era = draft_era;

  if draft_recipe_id = 'simple' then
    normalized_week_targets := null;

    if not has_updates then
      raise exception 'This habit is in Simple mode: it has no weekly goals to edit.';
    end if;
  end if;

  if not has_updates and normalized_week_targets is null then
    raise exception 'History draft must contain at least one update or week_targets.';
  end if;

  if has_updates then
    for update_entry in
      select value
      from jsonb_array_elements(normalized_updates)
    loop
      if nullif(update_entry ->> 'local_date', '') is null then
        raise exception 'Each history update requires local_date.';
      end if;

      if (update_entry ->> 'is_done') is null then
        raise exception 'Each history update requires is_done.';
      end if;
    end loop;
  end if;

  -- Simple: every date between the habit's start and the board's today,
  -- within the 168 days the board keeps.
  if has_updates and draft_recipe_id = 'simple' then
    draft_anchor := public.board_habit_era_anchor_date(draft_device.board_id, draft_era, draft_device.id);
    draft_today := greatest(
      coalesce(public.device_board_today(draft_device.id), '-infinity'::date),
      public.logical_local_date_for_timestamp(now(), draft_device.timezone, draft_device.day_reset_time)
    );

    for update_entry in
      select value
      from jsonb_array_elements(normalized_updates)
    loop
      if jsonb_typeof(update_entry -> 'is_done') <> 'boolean' then
        raise exception 'Each history update requires is_done true or false.';
      end if;

      -- Only YYYY-MM-DD (Postgres would also read words like 'today').
      if coalesce(update_entry ->> 'local_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'History update local_date must be YYYY-MM-DD.';
      end if;

      begin
        draft_date := (update_entry ->> 'local_date')::date;
      exception when others then
        raise exception 'History update local_date must be YYYY-MM-DD.';
      end;

      if draft_date > draft_today
        or draft_date < draft_today - 167
        or (draft_anchor is not null and draft_date < draft_anchor)
      then
        raise exception 'History update % is outside this habit''s days (% to %).',
          update_entry ->> 'local_date', greatest(coalesce(draft_anchor, draft_today - 167), draft_today - 167), draft_today;
      end if;
    end loop;
  end if;

  if normalized_week_targets is not null then
    select devices.*
    into target_device
    from public.devices devices
    where devices.id = p_device_id
    for update;

    if not found then
      raise exception 'Device not found.';
    end if;

    active_history_era := coalesce(public.device_active_history_era(p_device_id), 1);

    select habit_eras.weekly_target
    into current_era_weekly_target
    from public.board_habit_eras habit_eras
    where habit_eras.board_id = target_device.board_id
      and habit_eras.history_era = active_history_era;

    current_era_weekly_target := greatest(
      1,
      least(
        coalesce(current_era_weekly_target, target_device.weekly_target, 1),
        7
      )
    );

    perform public.persist_visible_week_targets_for_history_era(
      target_device.board_id,
      active_history_era,
      p_current_week_start,
      normalized_week_targets,
      current_era_weekly_target
    );
  end if;

  queued_command := public.queue_device_command(
    p_device_id => p_device_id,
    p_kind => 'apply_history_draft',
    p_payload => jsonb_strip_nulls(
      jsonb_build_object(
        'base_revision', p_base_revision,
        'current_week_start', p_current_week_start,
        'updates', normalized_updates,
        'week_targets', normalized_week_targets
      )
    ),
    p_request_key => coalesce(p_draft_id::text, gen_random_uuid()::text)
  );

  return jsonb_build_object(
    'command_id', queued_command.id,
    'status', queued_command.status
  );
end;
$function$;

create or replace function public.set_active_habit_start_date_from_app(p_device_id uuid, p_habit_started_on_local date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  target_device public.devices;
  active_history_era integer;
  current_history_era_started_at timestamptz;
  current_habit_started_on_local date;
  earliest_allowed_start date;
  recipe_command_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can update the habit start date for this device.';
  end if;

  if p_habit_started_on_local is null then
    raise exception 'Habit start date is required.';
  end if;

  select devices.*
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  if target_device.board_id is null then
    raise exception 'Device is missing its board.';
  end if;

  select
    coalesce(boards.active_history_era, 1),
    coalesce(boards.history_era_started_at, target_device.created_at, now())
  into
    active_history_era,
    current_history_era_started_at
  from public.boards boards
  where boards.id = target_device.board_id;

  if not found then
    active_history_era := 1;
    current_history_era_started_at := coalesce(target_device.created_at, now());
  end if;

  earliest_allowed_start := public.logical_local_date_for_timestamp(
    current_history_era_started_at,
    target_device.timezone,
    target_device.day_reset_time
  );

  select coalesce(eras.habit_started_on_local, earliest_allowed_start)
  into current_habit_started_on_local
  from public.board_habit_eras eras
  where eras.board_id = target_device.board_id
    and eras.history_era = active_history_era;

  if p_habit_started_on_local > current_habit_started_on_local then
    raise exception 'Habit start can only move earlier.';
  end if;

  insert into public.board_habit_eras (
    board_id,
    history_era,
    habit_name,
    daily_minimum,
    weekly_target,
    started_at,
    habit_started_on_local,
    ended_at
  )
  values (
    target_device.board_id,
    active_history_era,
    coalesce(nullif(btrim(target_device.name), ''), 'Habit Name'),
    null,
    greatest(1, least(coalesce(target_device.weekly_target, 1), 7)),
    current_history_era_started_at,
    p_habit_started_on_local,
    null
  )
  on conflict (board_id, history_era)
  do update
  set
    habit_started_on_local = excluded.habit_started_on_local,
    ended_at = null;

  -- Board modes: a board with a recipe engine gets the new anchor at once.
  if p_habit_started_on_local is distinct from current_habit_started_on_local then
    recipe_command_id := public.queue_board_recipe_for_device(target_device.id, true);
  end if;

  return jsonb_build_object(
    'device_id', target_device.id,
    'history_era', active_history_era,
    'habit_started_on_local', p_habit_started_on_local,
    'recipe_command_id', recipe_command_id
  );
end;
$function$;

create or replace function public.complete_device_onboarding_session(p_session_id uuid)
 RETURNS device_onboarding_sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  current_user_id uuid := auth.uid();
  current_session public.device_onboarding_sessions;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.id = p_session_id
    and sessions.user_id = current_user_id
  for update;

  if not found then
    raise exception 'Onboarding session not found.';
  end if;

  if current_session.status <> 'claimed' then
    raise exception 'Only claimed onboarding sessions can be finalized.';
  end if;

  update public.device_onboarding_sessions sessions
  set finalized_at = coalesce(sessions.finalized_at, now())
  where sessions.id = current_session.id
  returning * into current_session;

  if current_session.device_id is not null then
    update public.device_onboarding_sessions sessions
    set finalized_at = coalesce(sessions.finalized_at, current_session.finalized_at, now())
    where sessions.user_id = current_user_id
      and sessions.device_id = current_session.device_id
      and sessions.status = 'claimed'
      and sessions.finalized_at is null
      and sessions.id <> current_session.id
      and coalesce(sessions.claimed_at, sessions.created_at) <= coalesce(current_session.claimed_at, current_session.created_at);
  end if;

  -- Board modes: a board with a recipe engine gets the habit's recipe and
  -- anchor now (the snapshot reconciliation would send them later anyway).
  if current_session.device_id is not null and public.is_device_owner(current_session.device_id) then
    perform public.queue_board_recipe_for_device(current_session.device_id, false);
  end if;

  return current_session;
end;
$function$;

commit;
