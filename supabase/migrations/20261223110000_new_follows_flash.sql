begin;

-- A new follow starts with "Flash my board" on and an animation picked at
-- random for that person (the maintainer, 2026-12-23). The follower can change or turn
-- it off on that person's page. This replaces "a community follow starts with
-- flash off" (security review finding 3 in 20261215104000).
--
-- Follows that exist keep what they have, and so does the next board of
-- someone already followed: it takes the settings the follower has for them.
--
-- Following many people can't keep a board busy: still at most
-- flash_max_per_recipient_per_day flashes on a board in 24 hours, and the
-- board's own switch (devices.flash_for_following). New: at most 5 from one
-- person, over all their boards. It was 5 from each board, so five boards could
-- use up a follower's day now that later boards arrive with the flash on.
--
-- Goes live together with quiet hours (22:00 to 7:00, the receiving board's
-- time): community_settings.flash_quiet_hours_enforced = true, a setting and
-- not part of this file. See Docs/ops/live-update-plan.md.

-- One of the animations every board can play. The follower is there for a later
-- version that knows what their boards can play.
create or replace function public.random_flash_transition(p_follower_user_id uuid)
returns text
language sql
volatile
security definer
set search_path = public
as $$
  select names.name
  from unnest(array[
    'column_wipe', 'reverse_wipe', 'center_split', 'top_drop',
    'diagonal_wave', 'constellation', 'bottom_rise', 'edge_close',
    'reverse_diagonal', 'matrix_rain', 'venetian', 'pulse_ring',
    'laser_scan', 'spiral_collapse', 'glitch_overwrite', 'comet_overwrite'
  ]) as names(name)
  order by random()
  limit 1;
$$;

revoke all on function public.random_flash_transition(uuid) from public, anon, authenticated;

create or replace function public.community_add_follows(
  p_follower_user_id uuid,
  p_board_ids uuid[],
  p_source text default 'community'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  room integer;
  added integer := 0;
begin
  if p_follower_user_id is null or coalesce(array_length(p_board_ids, 1), 0) = 0 then
    return 0;
  end if;

  if p_source = 'legacy' then
    room := 2147483647;
  else
    room := settings.max_following_boards - (
      select count(*) from public.board_follows follows where follows.follower_user_id = p_follower_user_id
    );
  end if;

  if room <= 0 then
    return 0;
  end if;

  -- One choice per person, so all their boards arrive in the same way.
  insert into public.board_follows (
    follower_user_id, board_id, source,
    flash_enabled, flash_transition, flash_transition_speed, flash_dwell_seconds
  )
  with candidates as materialized (
    select boards.id as board_id, boards.owner_user_id
    from public.boards boards
    where boards.id = any (p_board_ids)
      and boards.owner_user_id <> p_follower_user_id
      and not exists (
        select 1 from public.board_follows existing
        where existing.follower_user_id = p_follower_user_id
          and existing.board_id = boards.id
      )
    order by boards.id
    limit room
  ),
  picked as materialized (
    select owners.owner_user_id, public.random_flash_transition(p_follower_user_id) as flash_transition
    from (select distinct candidates.owner_user_id from candidates) owners
  )
  select
    p_follower_user_id,
    candidates.board_id,
    p_source,
    coalesce(chosen.flash_enabled, true),
    coalesce(chosen.flash_transition, picked.flash_transition),
    coalesce(chosen.flash_transition_speed, 'balanced'),
    coalesce(chosen.flash_dwell_seconds, 15)
  from candidates
  join picked on picked.owner_user_id = candidates.owner_user_id
  -- Another board of someone already followed: what the follower has for them.
  -- Off for one of their boards means off for the new one.
  left join lateral (
    select
      bool_and(follows.flash_enabled) over () as flash_enabled,
      follows.flash_transition, follows.flash_transition_speed, follows.flash_dwell_seconds
    from public.board_follows follows
    join public.boards followed on followed.id = follows.board_id
    where follows.follower_user_id = p_follower_user_id
      and followed.owner_user_id = candidates.owner_user_id
    order by follows.created_at desc, follows.board_id
    limit 1
  ) chosen on true
  on conflict (follower_user_id, board_id) do nothing;
  get diagnostics added = row_count;

  return added;
end;
$$;

comment on column public.board_follows.flash_enabled is
  'Whether this board''s completions flash on the follower''s boards. A new follow starts with true and a random flash_transition (community_add_follows, approve_device_view_request).';

-- Approving a share code (20261215106000): the same start.
create or replace function public.approve_device_view_request(p_request_id uuid)
returns public.device_share_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_access public.device_share_requests;
  target_board_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into requested_access
  from public.device_share_requests requests
  where requests.id = p_request_id
  for update;

  if not found then
    raise exception 'Share request not found.';
  end if;

  if not public.is_device_owner(requested_access.device_id) then
    raise exception 'Only the owner can approve this request.';
  end if;

  if requested_access.status <> 'pending' then
    raise exception 'Only pending share requests can be approved.';
  end if;

  if public.community_blocked_between(auth.uid(), requested_access.requester_user_id) then
    raise exception 'Share request not found.';
  end if;

  select devices.board_id
  into target_board_id
  from public.devices devices
  where devices.id = requested_access.device_id;

  update public.device_share_requests requests
  set
    status = 'approved',
    approved_by_user_id = auth.uid(),
    responded_at = now()
  where requests.id = requested_access.id
  returning * into requested_access;

  if target_board_id is not null then
    -- The follow is the grant; the projection writes the viewer row
    -- (approved, approved_by = owner, approved_at = now()), as before.
    perform public.community_lock_devices(
      array(select devices.id from public.devices devices where devices.board_id = target_board_id)
    );

    -- Third review: a requester who already follows this board through the
    -- community becomes a share-code follower, as the owner just approved
    -- through the share code. Confirmation review: their own flash choice
    -- is kept (a new share-code follow starts with flashes on and a random
    -- animation, like every new follow).
    insert into public.board_follows (follower_user_id, board_id, source, flash_enabled, flash_transition)
    values (requested_access.requester_user_id, target_board_id, 'legacy', true, public.random_flash_transition(requested_access.requester_user_id))
    on conflict (follower_user_id, board_id) do update
    set source = 'legacy'
    where board_follows.source = 'community';

    -- Already following (a stale viewer row was revoked by hand): project
    -- again so the viewer row comes back.
    perform public.sync_board_grants(requested_access.device_id);

    delete from public.follow_requests requests
    where requests.requester_user_id = requested_access.requester_user_id
      and requests.owner_user_id = auth.uid()
      and requests.legacy_board_id = target_board_id;
  else
    -- A device without a board (never seen since boards exist): the old
    -- behaviour.
    insert into public.device_memberships (
      device_id, user_id, role, status, approved_by_user_id, approved_at
    )
    values (
      requested_access.device_id, requested_access.requester_user_id, 'viewer', 'approved', auth.uid(), now()
    )
    on conflict (device_id, user_id) do update
    set role = 'viewer', status = 'approved', approved_by_user_id = auth.uid(), approved_at = now();
  end if;

  return requested_access;
end;
$$;

-- The flash (20261216106000): only the count of 5 changed, from one board to
-- one person.
create or replace function public.queue_friend_celebration_from_device(p_hardware_uid text, p_device_auth_token text, p_source_local_date date, p_current_week_start date, p_today_row integer, p_weekly_target integer, p_board_days jsonb, p_palette_preset text, p_palette_custom jsonb DEFAULT '{}'::jsonb, p_emitted_at text DEFAULT NULL::text, p_week_targets jsonb DEFAULT NULL::jsonb, p_recipe jsonb DEFAULT NULL::jsonb, p_day_log jsonb DEFAULT NULL::jsonb)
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
  -- person can now reach one friend's board at most this many times in any
  -- 24 hours, counted by server time. 20261223110000: counted over all the
  -- boards that person has or had, not for each board.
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
  -- Board modes.
  normalized_recipe jsonb := case when jsonb_typeof(p_recipe) = 'null' then null else p_recipe end;
  normalized_day_log jsonb := case when jsonb_typeof(p_day_log) = 'null' then null else p_day_log end;
  source_recipe jsonb;
  source_recipe_id text;
  source_anchor_date date;
  source_has_modes boolean := false;
  recipient_week_targets jsonb;
  source_person_device_ids uuid[];
  source_person_pair_hashes text[];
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

  if not public.runtime_week_targets_json_is_valid(normalized_week_targets) then
    raise exception 'week_targets must be a 21-entry array of weekly targets between 0 and 7.';
  end if;

  if normalized_recipe is not null and not public.board_recipe_is_valid(normalized_recipe) then
    raise exception 'recipe is not a supported recipe.';
  end if;

  if not public.day_log_json_is_valid(normalized_day_log) then
    raise exception 'day_log must be {"end":"YYYY-MM-DD","n":168,"bits":"<42 lowercase hex characters>"}.';
  end if;

  if normalized_day_log is not null
    and (normalized_day_log ->> 'end')::date <> p_current_week_start + p_today_row
  then
    raise exception 'day_log end must be the board''s today (current_week_start + today_row).';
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

  -- Board modes: what the source board draws. The recipe it sent, else the
  -- one it last confirmed. A board without a recipe engine that sends
  -- neither recipe nor day log is the old shape: its payload is exactly as
  -- before.
  source_recipe := coalesce(normalized_recipe, public.board_recipe_for_id(authenticated_device.recipe_id));
  source_recipe_id := source_recipe ->> 'id';
  source_has_modes := normalized_recipe is not null
    or normalized_day_log is not null
    or coalesce(authenticated_device.recipe_engine, 0) >= 1;

  if source_has_modes then
    select coalesce(
      (
        select case
          when (snapshots.settings ->> 'anchor_date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
            then (snapshots.settings ->> 'anchor_date')::date
        end
        from public.device_runtime_snapshots snapshots
        where snapshots.device_id = authenticated_device.id
        order by snapshots.revision desc, snapshots.created_at desc
        limit 1
      ),
      public.board_habit_era_anchor_date(authenticated_device.board_id, active_history_era, authenticated_device.id),
      current_habit_started_on_local
    )
    into source_anchor_date;
  end if;

  select owners.user_id
  into source_owner_user_id
  from public.device_memberships owners
  where owners.device_id = authenticated_device.id
    and owners.role = 'owner'
    and owners.status = 'approved'
  limit 1;

  -- Removed boards too, so that swapping boards doesn't start a new count.
  source_person_device_ids := array(
    select owned.device_id
    from public.device_memberships owned
    where owned.user_id = source_owner_user_id
      and owned.role = 'owner'
    union
    select authenticated_device.id
  );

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
          coalesce(recipient_devices.recipe_engine, 0) as recipient_recipe_engine,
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
          -- Board modes: a board without a recipe engine cannot draw a Simple
          -- source. It is left out here, before the caps and the per-completion
          -- limit, so it spends neither.
          and (source_recipe_id is distinct from 'simple' or coalesce(recipient_devices.recipe_engine, 0) >= 1)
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
      recipient_recipe_engine integer,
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

    -- The pair hash (see above) of each of the person's boards with this one.
    source_person_pair_hashes := array(
      select encode(sha256(convert_to('addone.flash-pair:' || boards.id::text || ':' || recipient.recipient_device_id::text, 'UTF8')), 'hex')
      from unnest(source_person_device_ids) as boards(id)
    );

    if (
        select count(*)
        from public.device_commands commands
        where commands.device_id = recipient.recipient_device_id
          and commands.kind = 'play_friend_celebration'
          and commands.requested_at >= now() - interval '24 hours'
          and (
            commands.payload ->> 'source_device_id' = any (source_person_device_ids::text[])
            or (
              commands.request_key like 'friend-celebration:c:%'
              and split_part(commands.request_key, ':', 3) = any (source_person_pair_hashes)
            )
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
      -- A board without a recipe engine needs 1..7: a week with no goal shows
      -- the source's goal number.
      recipient_week_targets := public.board_week_targets_for_engine(
        normalized_week_targets,
        recipient.recipient_recipe_engine,
        p_weekly_target
      );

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
            'week_targets', recipient_week_targets,
            'habit_started_on_local', current_habit_started_on_local,
            'board_days', p_board_days,
            'palette_preset', resolved_palette_preset,
            'palette_custom', resolved_palette_custom,
            'emitted_at', emitted_at_key,
            'transition_style', recipient.celebration_transition,
            'transition_speed', recipient.celebration_transition_speed,
            'dwell_seconds', recipient.celebration_dwell_seconds
          )
        ) - (case when recipient.recipient_via_community then array['source_device_id', 'emitted_at'] else array[]::text[] end) || case
          -- Not stripped as a whole: the recipe's own "goal": null stays.
          when source_has_modes and recipient.recipient_recipe_engine >= 1 then
            jsonb_strip_nulls(jsonb_build_object('anchor_date', source_anchor_date, 'day_log', normalized_day_log))
            || case when source_recipe is not null then jsonb_build_object('recipe', source_recipe) else '{}'::jsonb end
          else '{}'::jsonb
        end,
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

commit;
