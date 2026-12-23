-- Saving History on a habit with weeks that had no goal.
--
-- A board reports 0 for a week without a goal: the weeks before a new board
-- was given one, and every week it spent in Simple. The app sends the 21
-- goals back with the edited days, and this function still took only 1 to 7,
-- so it refused the whole save. The board and
-- persist_visible_week_targets_for_history_era already take 0.
--
-- Same signature, grants and answers; only the check on week_targets changes.

begin;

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

    -- 0: no goal that week. Past weeks only; this week always has one.
    if not public.runtime_week_targets_json_is_valid(normalized_week_targets)
      or coalesce(normalized_week_targets ->> 0, '0') = '0'
    then
      raise exception 'week_targets must be a 21-entry array of weekly targets between 0 and 7, and this week''s from 1.';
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

commit;
