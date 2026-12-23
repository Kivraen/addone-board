begin;

-- (Third review: replays skipped per recipient, cancel only queued flashes,
-- community recipients get no source id or emitted_at and a hashed request
-- key; described in 20261216106000, which redefines this function.)
--
-- C1, data model 7: flash limits. queue_friend_celebration_from_device keeps
-- its signature, its validation and its existing limits (60 s expiry, 5 per
-- source board per recipient board in 24 hours, recipients online in the
-- last 2 minutes, the request key). Body from 20261212102000:514-690 (the
-- newest definition); only the recipient selection changes:
--   * at most community_settings.flash_max_recipients_per_completion (100)
--     recipient boards per completion, mutual follows first (this board's
--     owner is an approved viewer of a board the recipient owns), then the
--     longest-standing follows;
--   * at most community_settings.flash_max_per_recipient_per_day (20)
--     flashes per recipient board in 24 hours, from all sources;
--   * the recipient board's switch devices.flash_for_following (default on);
--   * quiet hours (devices.flash_quiet_hours, default on) only while
--     community_settings.flash_quiet_hours_enforced is on (off in C1).
-- The caps are counted from device_commands, the same rows the per-source
-- limit counts, so a cancelled (superseded) flash still counts.
-- Security review finding 3:
--   * a community follow flashes only after the follower turned it on
--     (board_follows.flash_enabled, default false, projected to the viewer
--     row's celebration_enabled); share-code follows keep flashing;
--   * a new flash supersedes only the same source board's earlier flashes
--     on a recipient board, never another source's (the command is inserted
--     directly, because queue_device_command cancels every queued flash on
--     the board);
--   * a board calling with its own credential (anon or authenticated, as
--     the firmware's direct HTTPS path does) gets no queued_count, so the
--     board, or whoever holds its credential, cannot tell how many
--     followers are online: the answer is {"expires_at": ...}. The gateway
--     calls with the service role and still gets {"queued_count",
--     "expires_at"} (it reads only the error; test 04 counts with it).
-- Requesters get no flash: they have no viewer row. Blocked and suspended
-- people have none either (sync_board_grants).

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
  command_request_key text;
  -- R1: the debug migration 20260407070000 put the board-supplied emitted_at
  -- into the request key, which removed the one-per-day bound. The key stays
  -- (a real board may complete, undo and complete again), but one source
  -- board can now reach one friend's board at most this many times in any
  -- 24 hours, counted by server time.
  max_celebrations_per_recipient_per_day constant integer := 5;
  -- C1: caps from community_settings (flash_max_recipients_per_completion,
  -- flash_max_per_recipient_per_day) and quiet hours.
  settings public.community_settings := public.community_current_settings();
  source_owner_user_id uuid;
  queued_count integer := 0;
  candidates_json jsonb;
  lock_device_id uuid;
  -- Third review: replays, and what a community recipient learns.
  recipient_pair_key text;
  inserted_count integer;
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

  select owners.user_id
  into source_owner_user_id
  from public.device_memberships owners
  where owners.device_id = authenticated_device.id
    and owners.role = 'owner'
    and owners.status = 'approved'
  limit 1;

  -- Recipients: as before, every board owned by an approved viewer of this
  -- board who has celebrations on, online in the last 2 minutes. The viewer
  -- rows are the projection of board_follows, so requesters, blocked and
  -- suspended people are never here. C1 adds: the recipient board's own
  -- switch (flash_for_following); quiet hours when enforced; at most
  -- flash_max_per_recipient_per_day flashes per recipient board from all
  -- sources in 24 hours; the existing 5 per source per recipient; and at
  -- most flash_max_recipients_per_completion boards, people this board's
  -- owner follows back first, then the longest-standing follows.
  -- Second review (flash): the per-recipient caps hold under concurrency
  -- and one recipient never fails the call for the others.
  --   * The candidates, best first (mutual follows, then the longest-standing
  --     follows), at most flash_max_recipients_per_completion + 20 of them,
  --     are locked in ascending device id order with the same advisory lock
  --     the command-queue trigger (enforce_device_command_payload_limit)
  --     takes per board. Two completions that share recipients therefore
  --     wait for each other instead of both counting under the cap, and
  --     cannot deadlock.
  --   * The caps are counted per recipient after its lock.
  --   * Each recipient is queued in its own subtransaction: a board whose
  --     command queue is full (or past its hourly command limit) is skipped,
  --     its earlier flash from this source is not cancelled, and the others
  --     still get theirs.
  select coalesce(
    jsonb_agg(to_jsonb(ranked) order by ranked.is_mutual desc, ranked.followed_at, ranked.recipient_device_id),
    '[]'::jsonb
  )
  into candidates_json
  from (
    select candidates.*
    from (
        select distinct on (recipient_devices.id)
          recipient_devices.id as recipient_device_id,
          coalesce(viewers.celebration_transition, 'column_wipe') as celebration_transition,
          coalesce(viewers.celebration_transition_speed, 'balanced') as celebration_transition_speed,
          coalesce(viewers.celebration_dwell_seconds, 15) as celebration_dwell_seconds,
          viewers.via_community as recipient_via_community,
          exists (
            select 1
            from public.device_memberships mutual
            join public.device_memberships mutual_owner
              on mutual_owner.device_id = mutual.device_id
             and mutual_owner.role = 'owner'
             and mutual_owner.status = 'approved'
             and mutual_owner.user_id = viewers.user_id
            where source_owner_user_id is not null
              and mutual.user_id = source_owner_user_id
              and mutual.role = 'viewer'
              and mutual.status = 'approved'
          ) as is_mutual,
          coalesce(viewers.approved_at, viewers.created_at) as followed_at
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
          and recipient_devices.flash_for_following
          and not (
            case
              when not (settings.flash_quiet_hours_enforced and recipient_devices.flash_quiet_hours) then false
              when settings.flash_quiet_start <= settings.flash_quiet_end then
                (timezone(coalesce(nullif(recipient_devices.timezone, ''), 'UTC'), now()))::time >= settings.flash_quiet_start
                and (timezone(coalesce(nullif(recipient_devices.timezone, ''), 'UTC'), now()))::time < settings.flash_quiet_end
              else
                (timezone(coalesce(nullif(recipient_devices.timezone, ''), 'UTC'), now()))::time >= settings.flash_quiet_start
                or (timezone(coalesce(nullif(recipient_devices.timezone, ''), 'UTC'), now()))::time < settings.flash_quiet_end
            end
          )
        order by recipient_devices.id
    ) candidates
    order by candidates.is_mutual desc, candidates.followed_at, candidates.recipient_device_id
    limit settings.flash_max_recipients_per_completion + 20
  ) ranked;

  for lock_device_id in
    select (entries ->> 'recipient_device_id')::uuid
    from jsonb_array_elements(candidates_json) entries
    order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended('addone.device-commands.' || lock_device_id::text, 0));
  end loop;

  for recipient in
    select *
    from jsonb_to_recordset(candidates_json) as ranked(
      recipient_device_id uuid,
      celebration_transition text,
      celebration_transition_speed text,
      celebration_dwell_seconds integer,
      recipient_via_community boolean,
      is_mutual boolean,
      followed_at timestamptz
    )
    order by ranked.is_mutual desc, ranked.followed_at, ranked.recipient_device_id
  loop
    exit when queued_count >= settings.flash_max_recipients_per_completion;

    -- Third review. A share-code (legacy) recipient keeps today's request
    -- key and payload exactly (old firmware). A community recipient's board
    -- (which its owner reads) gets no source device id and no board time:
    -- the payload leaves out source_device_id and emitted_at, and the
    -- request key is two hashes, of the (source, recipient) pair and of the
    -- event. The pair hash is what the per-source cap and the same-source
    -- cancel match for such rows. Both are computed for every recipient, so
    -- a follow that changes kind still counts its earlier flashes.
    recipient_pair_key := 'friend-celebration:c:' || encode(sha256(convert_to(
      'addone.flash-pair:' || authenticated_device.id::text || ':' || recipient.recipient_device_id::text, 'UTF8')), 'hex');
    if recipient.recipient_via_community then
      command_request_key := recipient_pair_key || ':' || encode(sha256(convert_to(
        'addone.flash-event:' || authenticated_device.id::text || ':' || p_source_local_date::text || ':' || emitted_at_key, 'UTF8')), 'hex');
    else
      command_request_key := format(
        'friend-celebration:%s:%s:%s:%s',
        recipient.recipient_device_id,
        authenticated_device.id,
        p_source_local_date::text,
        emitted_at_key
      );
    end if;

    -- A repeat of the same event (MQTT at-least-once delivery, retries) is
    -- a no-op for this recipient: nothing cancelled, nothing counted.
    if exists (select 1 from public.device_commands existing where existing.request_key = command_request_key) then
      continue;
    end if;

    if (
        select count(*)
        from public.device_commands commands
        where commands.device_id = recipient.recipient_device_id
          and commands.kind = 'play_friend_celebration'
          and commands.requested_at >= now() - interval '24 hours'
          and (
            commands.payload ->> 'source_device_id' = authenticated_device.id::text
            or commands.request_key like recipient_pair_key || ':%'
          )
      ) >= max_celebrations_per_recipient_per_day
      or (
        select count(*)
        from public.device_commands commands
        where commands.device_id = recipient.recipient_device_id
          and commands.kind = 'play_friend_celebration'
          and commands.requested_at >= now() - interval '24 hours'
      ) >= settings.flash_max_per_recipient_per_day then
      continue;
    end if;

    begin
      update public.device_commands commands
      set
        status = 'cancelled',
        last_error = 'Superseded by a newer friend celebration.'
      where commands.device_id = recipient.recipient_device_id
        and commands.status = 'queued'
        and commands.kind = 'play_friend_celebration'
        and (
          commands.payload ->> 'source_device_id' = authenticated_device.id::text
          or commands.request_key like recipient_pair_key || ':%'
        );

      -- Inserted here, not through queue_device_command: that function
      -- cancels every queued flash on the recipient board, whatever its
      -- source (finding 3). The request key still makes a repeat call a
      -- no-op, as it did there.
      insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
      select
        recipient.recipient_device_id,
        'play_friend_celebration',
        jsonb_strip_nulls(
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
        ) - (case when recipient.recipient_via_community then array['source_device_id', 'emitted_at'] else array[]::text[] end),
        auth.uid(),
        command_request_key
      where not exists (
        select 1 from public.device_commands existing
        where existing.request_key = command_request_key
      )
      on conflict do nothing;

      get diagnostics inserted_count = row_count;
      queued_count := queued_count + inserted_count;
    exception
      when raise_exception then
        -- The recipient board's queue is full: skip it.
        null;
    end;
  end loop;

  update public.devices devices
  set
    last_seen_at = now(),
    last_sync_at = now()
  where devices.id = authenticated_device.id;

  -- Finding 3: the count only for the gateway (service role).
  if auth.role() = 'service_role' then
    return jsonb_build_object(
      'queued_count', queued_count,
      'expires_at', expires_at_text
    );
  end if;

  return jsonb_build_object(
    'expires_at', expires_at_text
  );
end;
$function$;

-- CREATE OR REPLACE keeps the existing grants (anon and authenticated, as
-- the gateway calls it with the board's credential).

commit;
