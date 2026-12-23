begin;

-- R1 (rebuild plan): limits and validation on calls a board can make with a
-- valid credential. Anyone can build a board, so a valid credential no longer
-- implies well-behaved firmware.
--
--   * upload_device_runtime_snapshot: settings must be a JSON object of at
--     most 8 KB; board_days must be a 21x7 boolean matrix; the week start
--     must be a plausible date; an unrecognised timezone is ignored; each
--     board keeps at most 50 snapshot rows.
--   * create_device_onboarding_session: an unrecognised timezone is ignored.
--   * queue_friend_celebration_from_device: at most 5 celebrations from one
--     board to one friend's board in any 24 hours.

-- ---------------------------------------------------------------------------
-- Timezone check shared by device and app writers
-- ---------------------------------------------------------------------------

-- Accepts what the app and firmware can both resolve: "UTC", "GMT", a fixed
-- offset written as UTC+HH:MM between -12:00 and +14:00, or an IANA
-- Area/Location name this Postgres knows. pg_timezone_names is not used
-- because one lookup takes about 100 ms; resolving the name takes well under
-- a millisecond.
create or replace function public.is_valid_device_timezone(p_timezone text)
returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  offset_minutes integer;
begin
  if p_timezone is null or length(p_timezone) > 64 then
    return false;
  end if;

  if p_timezone ~ '^UTC[+-][0-9]{2}:[0-9]{2}$' then
    if substring(p_timezone from 8 for 2)::integer > 59 then
      return false;
    end if;

    offset_minutes :=
      substring(p_timezone from 5 for 2)::integer * 60
      + substring(p_timezone from 8 for 2)::integer;

    if substring(p_timezone from 4 for 1) = '-' then
      offset_minutes := offset_minutes * -1;
    end if;

    return offset_minutes between -720 and 840;
  end if;

  if p_timezone in ('UTC', 'GMT') then
    return true;
  end if;

  -- Area/Location or Area/Region/Location. This also keeps out POSIX-style
  -- strings such as "FOO5", which Postgres accepts and JavaScript does not.
  if p_timezone !~ '^[A-Za-z]+(/[A-Za-z0-9_+-]+){1,2}$' then
    return false;
  end if;

  if lower(p_timezone) ~ '^(posix|right)/' then
    return false;
  end if;

  begin
    perform timezone(p_timezone, now());
    return true;
  exception
    when others then
      return false;
  end;
end;
$$;

revoke all on function public.is_valid_device_timezone(text) from public, anon, authenticated;
grant execute on function public.is_valid_device_timezone(text) to service_role;

-- Sessions opened just before this migration could still carry an unchecked
-- timezone into redeem_device_onboarding_claim.
update public.device_onboarding_sessions sessions
set bootstrap_timezone = null
where sessions.status in ('awaiting_ap', 'awaiting_cloud')
  and sessions.bootstrap_timezone is not null
  and not public.is_valid_device_timezone(sessions.bootstrap_timezone);

-- ---------------------------------------------------------------------------
-- create_device_onboarding_session
-- (body otherwise identical to the definition live before this migration)
-- ---------------------------------------------------------------------------

create or replace function public.create_device_onboarding_session(p_hardware_profile_hint text DEFAULT NULL::text, p_bootstrap_timezone text DEFAULT NULL::text, p_bootstrap_day_reset_time time without time zone DEFAULT '00:00:00'::time without time zone, p_flow_kind text DEFAULT 'onboarding'::text, p_expected_device_id uuid DEFAULT NULL::uuid)
 returns table(id uuid, status public.device_onboarding_status, claim_token text, expires_at timestamp with time zone, created_at timestamp with time zone, hardware_profile_hint text, flow_kind text)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  current_user_id uuid := auth.uid();
  claim_token text := encode(extensions.gen_random_bytes(18), 'hex');
  new_session public.device_onboarding_sessions;
  normalized_bootstrap_timezone text := nullif(trim(coalesce(p_bootstrap_timezone, '')), '');
  normalized_expected_device_id uuid := p_expected_device_id;
  normalized_flow_kind text := case
    when nullif(trim(coalesce(p_flow_kind, '')), '') = 'recovery' then 'recovery'
    else 'onboarding'
  end;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  -- R1: an unrecognised timezone is ignored; the board keeps its own default.
  if normalized_bootstrap_timezone is not null
     and not public.is_valid_device_timezone(normalized_bootstrap_timezone) then
    normalized_bootstrap_timezone := null;
  end if;

  if normalized_flow_kind = 'recovery' then
    if normalized_expected_device_id is null then
      raise exception 'Recovery sessions require a target device.';
    end if;

    if not public.is_device_owner(normalized_expected_device_id) then
      raise exception 'Only the owner can recover that device.';
    end if;
  else
    normalized_expected_device_id := null;
  end if;

  update public.device_onboarding_sessions sessions
  set
    status = 'expired',
    last_error = coalesce(sessions.last_error, 'Session expired before the device completed onboarding.')
  where sessions.user_id = current_user_id
    and sessions.status in ('awaiting_ap', 'awaiting_cloud')
    and sessions.expires_at <= now();

  update public.device_onboarding_sessions sessions
  set
    status = 'cancelled',
    cancelled_at = now(),
    last_error = coalesce(sessions.last_error, 'Superseded by a newer onboarding session.')
  where sessions.user_id = current_user_id
    and sessions.status in ('awaiting_ap', 'awaiting_cloud');

  insert into public.device_onboarding_sessions (
    user_id,
    hardware_profile_hint,
    claim_token_hash,
    claim_token_prefix,
    bootstrap_timezone,
    bootstrap_day_reset_time,
    flow_kind,
    expected_device_id
  )
  values (
    current_user_id,
    nullif(trim(coalesce(p_hardware_profile_hint, '')), ''),
    public.hash_claim_token(claim_token),
    upper(substr(claim_token, 1, 6)),
    normalized_bootstrap_timezone,
    coalesce(p_bootstrap_day_reset_time, '00:00:00'::time),
    normalized_flow_kind,
    normalized_expected_device_id
  )
  returning * into new_session;

  return query
  select
    new_session.id,
    new_session.status,
    claim_token,
    new_session.expires_at,
    new_session.created_at,
    new_session.hardware_profile_hint,
    new_session.flow_kind;
end;
$function$;

-- ---------------------------------------------------------------------------
-- upload_device_runtime_snapshot
-- (body otherwise identical to the definition live before this migration)
-- ---------------------------------------------------------------------------

create or replace function public.upload_device_runtime_snapshot(p_hardware_uid text, p_device_auth_token text, p_revision bigint, p_current_week_start date, p_today_row integer, p_board_days jsonb, p_settings jsonb DEFAULT '{}'::jsonb, p_week_targets jsonb DEFAULT NULL::jsonb, p_board_hash text DEFAULT NULL::text, p_generated_at timestamp with time zone DEFAULT now())
 returns public.device_runtime_snapshots
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  active_history_era integer := 1;
  authenticated_device public.devices;
  current_era_weekly_target integer;
  day_index integer;
  desired_state boolean;
  local_date date;
  normalized_hash text := nullif(trim(coalesce(p_board_hash, '')), '');
  normalized_settings jsonb := coalesce(p_settings, '{}'::jsonb);
  normalized_week_targets jsonb := p_week_targets;
  next_ambient_auto boolean := case when normalized_settings ? 'ambient_auto' then (normalized_settings ->> 'ambient_auto')::boolean else null end;
  next_brightness smallint := nullif(trim(coalesce(normalized_settings ->> 'brightness', '')), '')::smallint;
  next_day_reset_time time := nullif(trim(coalesce(normalized_settings ->> 'day_reset_time', '')), '')::time;
  next_name text := nullif(trim(coalesce(normalized_settings ->> 'name', '')), '');
  next_palette_custom jsonb := case
    when normalized_settings ? 'palette_custom' and jsonb_typeof(normalized_settings -> 'palette_custom') = 'object'
      then normalized_settings -> 'palette_custom'
    else null
  end;
  next_palette_preset text := nullif(trim(coalesce(normalized_settings ->> 'palette_preset', '')), '');
  next_reward_enabled boolean := case when normalized_settings ? 'reward_enabled' then (normalized_settings ->> 'reward_enabled')::boolean else null end;
  next_reward_trigger public.device_reward_trigger := nullif(trim(coalesce(normalized_settings ->> 'reward_trigger', '')), '')::public.device_reward_trigger;
  next_reward_type public.device_reward_type := nullif(trim(coalesce(normalized_settings ->> 'reward_type', '')), '')::public.device_reward_type;
  next_timezone text := nullif(trim(coalesce(normalized_settings ->> 'timezone', '')), '');
  next_weekly_target smallint := nullif(trim(coalesce(normalized_settings ->> 'weekly_target', '')), '')::smallint;
  oldest_visible date;
  should_commit_history boolean := true;
  snapshot_row public.device_runtime_snapshots;
  visible_until date;
  week_entry jsonb;
  week_index integer;
  -- R1 limits. A real settings object from the firmware is under 800 bytes
  -- (buildSettingsJson serializes into a 768-byte document), so 8 KB leaves
  -- ten times the headroom. Only the newest snapshot is ever read back, so 50
  -- rows per board is ample.
  max_settings_bytes constant integer := 8192;
  max_snapshots_per_device constant integer := 50;
begin
  if jsonb_typeof(normalized_settings) = 'null' then
    normalized_settings := '{}'::jsonb;
  end if;

  if jsonb_typeof(normalized_settings) <> 'object' then
    raise exception 'settings must be a JSON object.';
  end if;

  if octet_length(normalized_settings::text) > max_settings_bytes then
    raise exception 'settings is too large.';
  end if;

  if public.board_days_json_is_valid(p_board_days) is not true then
    raise exception 'board_days must be a 21x7 boolean matrix.';
  end if;

  -- The firmware only uploads once its clock is at or after 2020-01-01 UTC
  -- (TimeService::saneUtc_), so the earliest week it can report starts on
  -- Monday 2019-12-30. The floor sits below that so no real board is refused.
  if p_current_week_start < date '2019-12-01' or p_current_week_start > current_date + 366 then
    raise exception 'current_week_start is out of range.';
  end if;

  if normalized_hash is not null and length(normalized_hash) > 128 then
    raise exception 'board_hash is too long.';
  end if;

  -- A timezone the server does not recognise is ignored, not stored: it is
  -- dropped from the device row and from the stored settings, so the app
  -- never has to render a board with a zone it cannot resolve.
  if next_timezone is not null and not public.is_valid_device_timezone(next_timezone) then
    next_timezone := null;
    normalized_settings := normalized_settings - 'timezone';
  end if;

  if p_revision < 0 then
    raise exception 'Snapshot revision must be non-negative.';
  end if;

  if p_current_week_start is null then
    raise exception 'Current week start is required.';
  end if;

  if p_today_row < 0 or p_today_row > 6 then
    raise exception 'today_row must be between 0 and 6.';
  end if;

  if normalized_settings ? 'palette_custom' and jsonb_typeof(normalized_settings -> 'palette_custom') <> 'object' then
    raise exception 'palette_custom must be a JSON object when provided.';
  end if;

  if jsonb_typeof(p_board_days) <> 'array' or jsonb_array_length(p_board_days) <> 21 then
    raise exception 'board_days must be a 21-column JSON array.';
  end if;

  if not public.week_targets_json_is_valid(normalized_week_targets) then
    raise exception 'week_targets must be a 21-entry array of weekly targets between 1 and 7.';
  end if;

  for week_entry in
    select value
    from jsonb_array_elements(p_board_days)
  loop
    if jsonb_typeof(week_entry) <> 'array' or jsonb_array_length(week_entry) <> 7 then
      raise exception 'Each board_days week entry must be a 7-row JSON array.';
    end if;
  end loop;

  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);
  active_history_era := coalesce(public.device_active_history_era(authenticated_device.id), 1);
  should_commit_history := authenticated_device.recovery_state <> 'recovering';

  select habit_eras.weekly_target
  into current_era_weekly_target
  from public.board_habit_eras habit_eras
  where habit_eras.board_id = authenticated_device.board_id
    and habit_eras.history_era = active_history_era;

  current_era_weekly_target := greatest(
    1,
    least(
      coalesce(current_era_weekly_target, authenticated_device.weekly_target, 1),
      7
    )
  );

  if normalized_hash is null then
    normalized_hash := md5(p_board_days::text || normalized_settings::text || coalesce(normalized_week_targets::text, 'null'));
  end if;

  if p_revision < coalesce(authenticated_device.last_runtime_revision, 0) then
    select *
    into snapshot_row
    from public.device_runtime_snapshots snapshots
    where snapshots.device_id = authenticated_device.id
    order by snapshots.revision desc, snapshots.created_at desc
    limit 1;

    if found then
      return snapshot_row;
    end if;
  end if;

  insert into public.device_runtime_snapshots as snapshots (
    device_id,
    history_era,
    revision,
    current_week_start,
    today_row,
    board_days,
    week_targets,
    settings,
    board_hash,
    generated_at
  )
  values (
    authenticated_device.id,
    active_history_era,
    p_revision,
    p_current_week_start,
    p_today_row,
    p_board_days,
    normalized_week_targets,
    normalized_settings,
    normalized_hash,
    p_generated_at
  )
  on conflict (device_id, revision) do update
  set
    history_era = excluded.history_era,
    current_week_start = excluded.current_week_start,
    today_row = excluded.today_row,
    board_days = excluded.board_days,
    week_targets = excluded.week_targets,
    settings = excluded.settings,
    board_hash = excluded.board_hash,
    generated_at = greatest(snapshots.generated_at, excluded.generated_at)
  returning * into snapshot_row;

  -- Keep the row just written plus the newest (max - 1) others for this board.
  delete from public.device_runtime_snapshots stale
  where stale.device_id = authenticated_device.id
    and stale.id <> snapshot_row.id
    and stale.id not in (
      select recent.id
      from public.device_runtime_snapshots recent
      where recent.device_id = authenticated_device.id
        and recent.id <> snapshot_row.id
      order by recent.created_at desc, recent.revision desc
      limit max_snapshots_per_device - 1
    );

  if should_commit_history then
    oldest_visible := p_current_week_start - 140;
    visible_until := p_current_week_start + 6;

    delete from public.device_day_states states
    where states.device_id = authenticated_device.id
      and states.history_era = active_history_era
      and states.local_date between oldest_visible and visible_until;

    for week_index in 0..20 loop
      for day_index in 0..6 loop
        local_date := p_current_week_start - (week_index * 7) + day_index;
        desired_state := coalesce((p_board_days -> week_index ->> day_index)::boolean, false);

        insert into public.device_day_states (
          device_id,
          history_era,
          local_date,
          is_done,
          effective_at,
          updated_from,
          updated_by_user_id
        )
        values (
          authenticated_device.id,
          active_history_era,
          local_date,
          desired_state,
          p_generated_at,
          'device',
          null
        );
      end loop;
    end loop;
  end if;

  if should_commit_history and authenticated_device.board_id is not null and normalized_week_targets is not null then
    perform public.persist_visible_week_targets_for_history_era(
      authenticated_device.board_id,
      active_history_era,
      p_current_week_start,
      normalized_week_targets,
      current_era_weekly_target
    );
  end if;

  update public.devices devices
  set
    name = coalesce(next_name, devices.name),
    timezone = coalesce(next_timezone, devices.timezone),
    day_reset_time = coalesce(next_day_reset_time, devices.day_reset_time),
    weekly_target = coalesce(next_weekly_target, devices.weekly_target),
    palette_preset = coalesce(next_palette_preset, devices.palette_preset),
    palette_custom = coalesce(next_palette_custom, devices.palette_custom),
    reward_enabled = coalesce(next_reward_enabled, devices.reward_enabled),
    reward_type = coalesce(next_reward_type, devices.reward_type),
    reward_trigger = coalesce(next_reward_trigger, devices.reward_trigger),
    brightness = coalesce(next_brightness, devices.brightness),
    ambient_auto = coalesce(next_ambient_auto, devices.ambient_auto),
    last_runtime_revision = greatest(coalesce(devices.last_runtime_revision, 0), p_revision),
    last_seen_at = now(),
    last_snapshot_at = p_generated_at,
    last_snapshot_hash = normalized_hash,
    last_sync_at = now()
  where devices.id = authenticated_device.id
  returning * into authenticated_device;

  if should_commit_history and authenticated_device.board_id is not null then
    insert into public.board_backups as backups (
      board_id,
      history_era,
      backup_day,
      board_days,
      week_targets,
      current_week_start,
      today_row,
      settings,
      source_device_id,
      source_snapshot_revision,
      source_snapshot_hash,
      backed_up_at
    )
    values (
      authenticated_device.board_id,
      active_history_era,
      timezone('utc', p_generated_at)::date,
      p_board_days,
      normalized_week_targets,
      p_current_week_start,
      p_today_row,
      normalized_settings,
      authenticated_device.id,
      p_revision,
      normalized_hash,
      p_generated_at
    )
    on conflict (board_id, history_era, backup_day) do update
    set
      board_days = excluded.board_days,
      week_targets = excluded.week_targets,
      current_week_start = excluded.current_week_start,
      today_row = excluded.today_row,
      settings = excluded.settings,
      source_device_id = excluded.source_device_id,
      source_snapshot_revision = excluded.source_snapshot_revision,
      source_snapshot_hash = excluded.source_snapshot_hash,
      backed_up_at = excluded.backed_up_at,
      updated_at = now();

    delete from public.board_backups backups
    where backups.board_id = authenticated_device.board_id
      and backups.history_era = active_history_era
      and backups.id not in (
        select recent.id
        from public.board_backups recent
        where recent.board_id = authenticated_device.board_id
          and recent.history_era = active_history_era
        order by recent.backed_up_at desc, recent.created_at desc
        limit 21
      );
  end if;

  return snapshot_row;
end;
$function$;

-- ---------------------------------------------------------------------------
-- queue_friend_celebration_from_device
-- (body otherwise identical to the definition live before this migration)
-- ---------------------------------------------------------------------------

create or replace function public.queue_friend_celebration_from_device(p_hardware_uid text, p_device_auth_token text, p_source_local_date date, p_current_week_start date, p_today_row integer, p_weekly_target integer, p_board_days jsonb, p_palette_preset text, p_palette_custom jsonb DEFAULT '{}'::jsonb, p_emitted_at text DEFAULT NULL::text, p_week_targets jsonb DEFAULT NULL::jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  authenticated_device public.devices;
  active_history_era integer := 1;
  recipient record;
  expires_at timestamptz := now() + interval '60 seconds';
  emitted_at_text text := nullif(trim(coalesce(p_emitted_at, '')), '');
  emitted_at_key text := coalesce(emitted_at_text, to_char(timezone('UTC', now()), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  expires_at_text text := to_char(timezone('UTC', expires_at), 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  normalized_week_targets jsonb := p_week_targets;
  current_habit_started_on_local date;
  resolved_palette_custom jsonb := '{}'::jsonb;
  resolved_palette_preset text := 'classic';
  queued_count integer := 0;
  command_request_key text;
  -- R1: the debug migration 20260407070000 put the board-supplied emitted_at
  -- into the request key, which removed the one-per-day bound. The key stays
  -- (a real board may complete, undo and complete again), but one source
  -- board can now reach one friend's board at most this many times in any
  -- 24 hours, counted by server time.
  max_celebrations_per_recipient_per_day constant integer := 5;
  recent_celebration_count integer;
begin
  if emitted_at_text is not null and length(emitted_at_text) > 40 then
    raise exception 'emitted_at is too long.';
  end if;

  if p_source_local_date is null then
    raise exception 'Source local date is required.';
  end if;

  if p_current_week_start is null then
    raise exception 'current_week_start is required.';
  end if;

  if p_today_row is null or p_today_row < 0 or p_today_row > 6 then
    raise exception 'today_row must be between 0 and 6.';
  end if;

  if p_weekly_target is null or p_weekly_target < 1 or p_weekly_target > 7 then
    raise exception 'weekly_target must be between 1 and 7.';
  end if;

  if jsonb_typeof(coalesce(p_palette_custom, '{}'::jsonb)) <> 'object' then
    raise exception 'palette_custom must be a JSON object.';
  end if;

  if not public.board_days_json_is_valid(p_board_days) then
    raise exception 'board_days must be a 21x7 boolean matrix.';
  end if;

  if not public.week_targets_json_is_valid(normalized_week_targets) then
    raise exception 'week_targets must be a 21-entry array of weekly targets between 1 and 7.';
  end if;

  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);
  active_history_era := coalesce(public.device_active_history_era(authenticated_device.id), 1);

  resolved_palette_preset := coalesce(
    nullif(trim(coalesce(authenticated_device.palette_preset, '')), ''),
    nullif(trim(coalesce(p_palette_preset, '')), ''),
    'classic'
  );
  resolved_palette_custom := case
    when jsonb_typeof(authenticated_device.palette_custom) = 'object' then authenticated_device.palette_custom
    when jsonb_typeof(coalesce(p_palette_custom, '{}'::jsonb)) = 'object' then coalesce(p_palette_custom, '{}'::jsonb)
    else '{}'::jsonb
  end;

  select habit_eras.habit_started_on_local
  into current_habit_started_on_local
  from public.board_habit_eras habit_eras
  where habit_eras.board_id = authenticated_device.board_id
    and habit_eras.history_era = active_history_era
  limit 1;

  if current_habit_started_on_local is null then
    current_habit_started_on_local := public.logical_local_date_for_timestamp(
      authenticated_device.created_at,
      authenticated_device.timezone,
      authenticated_device.day_reset_time
    );
  end if;

  for recipient in
    select distinct
      recipient_devices.id as recipient_device_id,
      coalesce(viewers.celebration_transition, 'column_wipe') as celebration_transition,
      coalesce(viewers.celebration_transition_speed, 'balanced') as celebration_transition_speed,
      coalesce(viewers.celebration_dwell_seconds, 15) as celebration_dwell_seconds
    from public.device_memberships viewers
    join public.device_memberships recipient_owners
      on recipient_owners.user_id = viewers.user_id
     and recipient_owners.role = 'owner'
     and recipient_owners.status = 'approved'
    join public.devices recipient_devices
      on recipient_devices.id = recipient_owners.device_id
    where viewers.device_id = authenticated_device.id
      and viewers.role = 'viewer'
      and viewers.status = 'approved'
      and viewers.celebration_enabled = true
      and recipient_devices.id <> authenticated_device.id
      and recipient_devices.last_seen_at >= now() - interval '2 minutes'
  loop
    select count(*)
    into recent_celebration_count
    from public.device_commands commands
    where commands.device_id = recipient.recipient_device_id
      and commands.kind = 'play_friend_celebration'
      and commands.requested_at >= now() - interval '24 hours'
      and commands.payload ->> 'source_device_id' = authenticated_device.id::text;

    if recent_celebration_count >= max_celebrations_per_recipient_per_day then
      continue;
    end if;

    command_request_key := format(
      'friend-celebration:%s:%s:%s:%s',
      recipient.recipient_device_id,
      authenticated_device.id,
      p_source_local_date::text,
      emitted_at_key
    );

    update public.device_commands commands
    set
      status = 'cancelled',
      last_error = 'Superseded by a newer friend celebration.'
    where commands.device_id = recipient.recipient_device_id
      and commands.status in ('queued', 'delivered')
      and commands.kind = 'play_friend_celebration';

    perform public.queue_device_command(
      p_device_id => recipient.recipient_device_id,
      p_kind => 'play_friend_celebration',
      p_payload => jsonb_strip_nulls(
        jsonb_build_object(
          'source_device_id', authenticated_device.id,
          'source_local_date', p_source_local_date::text,
          'expires_at', expires_at_text,
          'current_week_start', p_current_week_start::text,
          'today_row', p_today_row,
          'weekly_target', p_weekly_target,
          'week_targets', normalized_week_targets,
          'habit_started_on_local', current_habit_started_on_local,
          'board_days', p_board_days,
          'palette_preset', resolved_palette_preset,
          'palette_custom', resolved_palette_custom,
          'emitted_at', emitted_at_key,
          'transition_style', recipient.celebration_transition,
          'transition_speed', recipient.celebration_transition_speed,
          'dwell_seconds', recipient.celebration_dwell_seconds
        )
      ),
      p_request_key => command_request_key
    );

    queued_count := queued_count + 1;
  end loop;

  update public.devices devices
  set
    last_seen_at = now(),
    last_sync_at = now()
  where devices.id = authenticated_device.id;

  return jsonb_build_object(
    'queued_count', queued_count,
    'expires_at', expires_at_text
  );
end;
$function$;

commit;
