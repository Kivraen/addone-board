begin;

-- R1 (rebuild plan), device credential lifecycle. One concern: who may set,
-- read, keep or lose a board's cloud credential and its broker password.
--
-- 1. The device auth token hash moves out of public.devices into a private
--    table no client role can read. The shipped app selects devices(*), so a
--    column-level REVOKE would break it; an always-null column does not.
-- 2. report_device_factory_reset gets back the two steps that migration
--    20260420010000 dropped: revoke the broker password, and finalize a
--    pending account removal. It still clears the credential.
-- 3. A change of owner in claim_device_for_user revokes the broker password.
-- 4. redeem_device_onboarding_claim no longer answers "claimed" when the board
--    already has a credential and the caller did not present it.
-- 5. claim_device(text,text,text,bigint) is closed to client roles. No screen
--    in the app, no firmware, tool, service or edge function calls it.
--
-- Still open for R2 (board identity): a board with no stored credential is
-- claimed on first use by whoever presents a valid claim token, and the
-- reset-window transfer to a different owner needs only the reset epoch.

-- ---------------------------------------------------------------------------
-- Private credential table
-- ---------------------------------------------------------------------------

create table if not exists public.device_auth_tokens (
  device_id uuid primary key references public.devices(id) on delete cascade,
  token_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.device_auth_tokens is
  'Hash of each board''s cloud credential. Private: only SECURITY DEFINER functions touch it. Replaces devices.device_auth_token_hash, which is kept as an always-null column so that select * keeps working for the shipped app.';

alter table public.device_auth_tokens enable row level security;

revoke all on table public.device_auth_tokens from public, anon, authenticated, service_role;

insert into public.device_auth_tokens (device_id, token_hash)
select devices.id, devices.device_auth_token_hash
from public.devices devices
where devices.device_auth_token_hash is not null
on conflict (device_id) do update
set
  token_hash = excluded.token_hash,
  updated_at = now();

update public.devices devices
set device_auth_token_hash = null
where devices.device_auth_token_hash is not null;

alter table public.devices
  drop constraint if exists devices_device_auth_token_hash_retired;

alter table public.devices
  add constraint devices_device_auth_token_hash_retired
  check (device_auth_token_hash is null);

comment on column public.devices.device_auth_token_hash is
  'Retired in R1 and always null. The credential hash lives in public.device_auth_tokens.';

create or replace function public.device_auth_token_hash_for(p_device_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select tokens.token_hash
  from public.device_auth_tokens tokens
  where tokens.device_id = p_device_id;
$$;

create or replace function public.store_device_auth_token_hash(p_device_id uuid, p_token_hash text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_device_id is null then
    return;
  end if;

  if p_token_hash is null then
    delete from public.device_auth_tokens tokens
    where tokens.device_id = p_device_id;
    return;
  end if;

  insert into public.device_auth_tokens (device_id, token_hash)
  values (p_device_id, p_token_hash)
  on conflict (device_id) do update
  set
    token_hash = excluded.token_hash,
    updated_at = now();
end;
$$;

revoke all on function public.device_auth_token_hash_for(uuid) from public, anon, authenticated, service_role;
revoke all on function public.store_device_auth_token_hash(uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- authenticate_device: same checks, same errors, reads the private table
-- ---------------------------------------------------------------------------

create or replace function public.authenticate_device(
  p_hardware_uid text,
  p_device_auth_token text
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_hardware_uid text := nullif(trim(p_hardware_uid), '');
  normalized_device_auth_token text := nullif(trim(coalesce(p_device_auth_token, '')), '');
  authenticated_device public.devices;
  stored_token_hash text;
begin
  if normalized_hardware_uid is null then
    raise exception 'Hardware UID is required.';
  end if;

  if normalized_device_auth_token is null then
    raise exception 'Device auth token is required.';
  end if;

  select *
  into authenticated_device
  from public.devices devices
  where devices.hardware_uid = normalized_hardware_uid
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  if authenticated_device.account_removal_state = 'removed' then
    raise exception 'Device was removed from its account and must be onboarded again.';
  end if;

  stored_token_hash := public.device_auth_token_hash_for(authenticated_device.id);

  if stored_token_hash is null then
    raise exception 'Device auth token is not registered.';
  end if;

  if stored_token_hash <> public.hash_claim_token(normalized_device_auth_token) then
    raise exception 'Device authentication failed.';
  end if;

  return authenticated_device;
end;
$$;

-- ---------------------------------------------------------------------------
-- register_factory_device (bench tool, service role only)
-- ---------------------------------------------------------------------------

create or replace function public.register_factory_device(
  p_hardware_uid text,
  p_device_auth_token text,
  p_name text default null,
  p_hardware_profile text default null,
  p_firmware_version text default null
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_hardware_uid text := nullif(trim(p_hardware_uid), '');
  normalized_device_auth_token text := nullif(trim(coalesce(p_device_auth_token, '')), '');
  normalized_name text := nullif(trim(coalesce(p_name, '')), '');
  normalized_profile text := nullif(trim(coalesce(p_hardware_profile, '')), '');
  normalized_firmware text := nullif(trim(coalesce(p_firmware_version, '')), '');
  registered_device public.devices;
begin
  if normalized_hardware_uid is null then
    raise exception 'Hardware UID is required.';
  end if;

  if normalized_device_auth_token is null then
    raise exception 'Device auth token is required.';
  end if;

  select *
  into registered_device
  from public.devices devices
  where devices.hardware_uid = normalized_hardware_uid
  for update;

  if found then
    if registered_device.account_removal_state = 'removed' then
      raise exception 'Removed devices must be onboarded again through setup.';
    end if;

    update public.devices devices
    set
      name = coalesce(normalized_name, devices.name),
      hardware_profile = coalesce(normalized_profile, devices.hardware_profile),
      firmware_version = coalesce(normalized_firmware, devices.firmware_version),
      account_removal_state = 'active',
      account_removal_mode = null,
      account_removal_requested_at = null,
      account_removal_deadline_at = null,
      account_removal_completed_at = null,
      account_removal_completion = null
    where devices.id = registered_device.id
    returning * into registered_device;
  else
    insert into public.devices (
      hardware_uid,
      hardware_profile,
      name,
      firmware_version,
      account_removal_state
    )
    values (
      normalized_hardware_uid,
      coalesce(normalized_profile, 'addone-v1'),
      coalesce(normalized_name, 'AddOne'),
      coalesce(normalized_firmware, 'unknown'),
      'active'
    )
    returning * into registered_device;
  end if;

  perform public.store_device_auth_token_hash(
    registered_device.id,
    public.hash_claim_token(normalized_device_auth_token)
  );

  return registered_device;
end;
$$;

-- ---------------------------------------------------------------------------
-- finalize_device_account_removal: unchanged behaviour, clears the private row
-- ---------------------------------------------------------------------------

create or replace function public.finalize_device_account_removal(
  p_device_id uuid,
  p_actor_user_id uuid default null,
  p_completion public.device_account_removal_completion default 'account_only'
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  previous_board_id uuid;
  effective_mode public.device_account_removal_mode;
begin
  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  previous_board_id := target_device.board_id;
  effective_mode := coalesce(
    target_device.account_removal_mode,
    case
      when p_completion = 'account_only' then 'account_only_remove'::public.device_account_removal_mode
      else 'remote_reset_remove'::public.device_account_removal_mode
    end
  );

  update public.device_memberships memberships
  set
    status = 'revoked',
    approved_at = coalesce(memberships.approved_at, now()),
    approved_by_user_id = coalesce(memberships.approved_by_user_id, p_actor_user_id)
  where memberships.device_id = target_device.id
    and memberships.status = 'approved';

  update public.device_share_requests requests
  set
    status = 'cancelled',
    responded_at = coalesce(requests.responded_at, now()),
    approved_by_user_id = coalesce(requests.approved_by_user_id, p_actor_user_id)
  where requests.device_id = target_device.id
    and requests.status = 'pending';

  update public.device_share_codes share_codes
  set
    is_active = false,
    expires_at = coalesce(share_codes.expires_at, now())
  where share_codes.device_id = target_device.id;

  perform public.revoke_device_mqtt_credentials(target_device.id);
  perform public.store_device_auth_token_hash(target_device.id, null);

  update public.devices devices
  set
    board_id = null,
    recovery_state = 'needs_recovery',
    account_removal_state = 'removed',
    account_removal_mode = effective_mode,
    account_removal_requested_at = coalesce(devices.account_removal_requested_at, now()),
    account_removal_deadline_at = null,
    account_removal_completed_at = now(),
    account_removal_completion = p_completion
  where devices.id = target_device.id
  returning * into target_device;

  perform public.archive_board_if_orphaned(previous_board_id);

  return target_device;
end;
$$;

-- ---------------------------------------------------------------------------
-- report_device_factory_reset: restore the broker revoke and removal finalize
-- ---------------------------------------------------------------------------

create or replace function public.report_device_factory_reset(
  p_hardware_uid text,
  p_device_auth_token text,
  p_reset_epoch bigint default 0
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  next_reset_epoch bigint := greatest(coalesce(p_reset_epoch, 0), 0);
begin
  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  -- The board wipes its stored broker password right after this call, so the
  -- old one must stop working for anyone who copied it off the board earlier.
  perform public.revoke_device_mqtt_credentials(authenticated_device.id);

  update public.devices devices
  set
    reset_epoch = greatest(devices.reset_epoch, next_reset_epoch),
    last_factory_reset_at = now(),
    last_seen_at = now(),
    last_sync_at = now(),
    recovery_state = case
      when devices.account_removal_state = 'pending_device_reset' then devices.recovery_state
      else 'needs_recovery'
    end
  where devices.id = authenticated_device.id
  returning * into authenticated_device;

  -- The board generates a new credential after the wipe. Clearing the stored
  -- hash lets the next claim register it (kept from migration 20260420010000).
  perform public.store_device_auth_token_hash(authenticated_device.id, null);

  if authenticated_device.account_removal_state = 'pending_device_reset' then
    authenticated_device := public.finalize_device_account_removal(
      p_device_id => authenticated_device.id,
      p_actor_user_id => null,
      p_completion => 'device_confirmed'
    );
  end if;

  return authenticated_device;
end;
$$;

comment on function public.report_device_factory_reset(text, text, bigint) is
  'Called by the board immediately before it wipes its storage during a factory reset. Bumps reset_epoch, revokes the broker password, clears the stored credential hash so the board can claim again with a fresh one, and completes a pending "remove from account" if one is waiting for this reset.';

-- ---------------------------------------------------------------------------
-- claim_device_for_user: revoke the broker password when the owner changes
-- (body otherwise identical to migration 20260527163252)
-- ---------------------------------------------------------------------------

create or replace function public.claim_device_for_user(p_owner_user_id uuid, p_hardware_uid text, p_name text DEFAULT NULL::text, p_hardware_profile text DEFAULT NULL::text, p_firmware_version text DEFAULT NULL::text, p_reset_epoch bigint DEFAULT 0)
 returns public.devices
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  normalized_hardware_uid text := nullif(trim(p_hardware_uid), '');
  normalized_name text := nullif(trim(coalesce(p_name, '')), '');
  normalized_profile text := nullif(trim(coalesce(p_hardware_profile, '')), '');
  normalized_firmware text := nullif(trim(coalesce(p_firmware_version, '')), '');
  requested_reset_epoch bigint := greatest(coalesce(p_reset_epoch, 0), 0);
  claimed_device public.devices;
  current_owner_user_id uuid;
  previous_board_id uuid;
  target_board_id uuid;
  target_history_era integer := 1;
  requires_transfer_reassignment boolean := false;
  reported_reset_transfer_reassignment boolean := false;
  reported_same_owner_reset_recovery boolean := false;
  same_owner_reset_recovery boolean := false;
  has_recovery_backup boolean := false;
  should_reset_runtime_state boolean := false;
begin
  if p_owner_user_id is null then
    raise exception 'Owner user is required.';
  end if;

  if normalized_hardware_uid is null then
    raise exception 'Hardware UID is required.';
  end if;

  select *
  into claimed_device
  from public.devices devices
  where devices.hardware_uid = normalized_hardware_uid
  for update;

  if not found then
    raise exception 'Device is not registered for beta setup.';
  end if;

  previous_board_id := claimed_device.board_id;

  select memberships.user_id
  into current_owner_user_id
  from public.device_memberships memberships
  where memberships.device_id = claimed_device.id
    and memberships.role = 'owner'
    and memberships.status = 'approved'
  limit 1;

  reported_reset_transfer_reassignment :=
    requested_reset_epoch = claimed_device.reset_epoch
    and current_owner_user_id is not null
    and current_owner_user_id <> p_owner_user_id
    and claimed_device.recovery_state = 'needs_recovery'
    and claimed_device.last_factory_reset_at is not null;

  reported_same_owner_reset_recovery :=
    requested_reset_epoch = claimed_device.reset_epoch
    and current_owner_user_id = p_owner_user_id
    and claimed_device.recovery_state = 'needs_recovery'
    and claimed_device.last_factory_reset_at is not null;

  if current_owner_user_id is not null
     and current_owner_user_id <> p_owner_user_id
     and not reported_reset_transfer_reassignment then
    raise exception 'Device is already claimed by another owner.';
  end if;

  requires_transfer_reassignment :=
    reported_reset_transfer_reassignment
    and current_owner_user_id is not null
    and current_owner_user_id <> p_owner_user_id;

  same_owner_reset_recovery :=
    (requested_reset_epoch > claimed_device.reset_epoch or reported_same_owner_reset_recovery)
    and current_owner_user_id = p_owner_user_id;

  if requires_transfer_reassignment then
    update public.device_memberships memberships
    set
      status = 'revoked',
      approved_at = coalesce(memberships.approved_at, now()),
      approved_by_user_id = coalesce(memberships.approved_by_user_id, p_owner_user_id)
    where memberships.device_id = claimed_device.id
      and memberships.status = 'approved';

    update public.device_share_requests requests
    set
      status = 'cancelled',
      responded_at = coalesce(requests.responded_at, now()),
      approved_by_user_id = coalesce(requests.approved_by_user_id, p_owner_user_id)
    where requests.device_id = claimed_device.id
      and requests.status = 'pending';

    update public.device_share_codes share_codes
    set
      is_active = false,
      expires_at = coalesce(share_codes.expires_at, now())
    where share_codes.device_id = claimed_device.id;

    -- R1: the board changes hands, so the broker password issued under the
    -- previous owner must not survive the transfer.
    perform public.revoke_device_mqtt_credentials(claimed_device.id);

    target_board_id := public.create_board_for_owner(p_owner_user_id);
  elsif current_owner_user_id is null then
    target_board_id := public.create_board_for_owner(p_owner_user_id);
  else
    target_board_id := coalesce(
      claimed_device.board_id,
      public.create_board_for_owner(p_owner_user_id)
    );
  end if;

  should_reset_runtime_state :=
    previous_board_id is distinct from target_board_id
    or requested_reset_epoch > claimed_device.reset_epoch
    or reported_same_owner_reset_recovery;

  if previous_board_id is distinct from target_board_id then
    target_history_era := public.next_device_history_era(claimed_device.id);

    update public.boards boards
    set
      active_history_era = target_history_era,
      history_era_started_at = now()
    where boards.id = target_board_id
    returning coalesce(boards.active_history_era, 1) into target_history_era;
  else
    select coalesce(boards.active_history_era, 1)
    into target_history_era
    from public.boards boards
    where boards.id = target_board_id;
  end if;

  has_recovery_backup :=
    same_owner_reset_recovery
    and public.board_has_valid_backup(target_board_id, target_history_era);

  if should_reset_runtime_state then
    update public.device_commands commands
    set
      status = 'cancelled',
      last_error = 'Invalidated by a fresh device claim.'
    where commands.device_id = claimed_device.id
      and commands.status in ('queued', 'delivered');
  end if;

  update public.devices devices
  set
    board_id = target_board_id,
    reset_epoch = greatest(devices.reset_epoch, requested_reset_epoch),
    name = coalesce(normalized_name, devices.name),
    hardware_profile = coalesce(normalized_profile, devices.hardware_profile),
    firmware_version = coalesce(normalized_firmware, devices.firmware_version),
    last_runtime_revision = case
      when should_reset_runtime_state then 0
      else coalesce(devices.last_runtime_revision, 0)
    end,
    last_seen_at = now(),
    last_factory_reset_at = case
      when requested_reset_epoch > devices.reset_epoch then now()
      else devices.last_factory_reset_at
    end,
    last_snapshot_at = case
      when should_reset_runtime_state then null
      else devices.last_snapshot_at
    end,
    last_snapshot_hash = case
      when should_reset_runtime_state then null
      else devices.last_snapshot_hash
    end,
    last_sync_at = now(),
    recovery_state = case
      when same_owner_reset_recovery and has_recovery_backup then 'recovering'::public.device_recovery_state
      when previous_board_id is distinct from target_board_id then 'ready'::public.device_recovery_state
      when requested_reset_epoch > devices.reset_epoch then 'ready'::public.device_recovery_state
      when reported_same_owner_reset_recovery and not has_recovery_backup then 'ready'::public.device_recovery_state
      else coalesce(devices.recovery_state, 'ready'::public.device_recovery_state)
    end,
    account_removal_state = 'active',
    account_removal_mode = null,
    account_removal_requested_at = null,
    account_removal_deadline_at = null,
    account_removal_completed_at = null,
    account_removal_completion = null
  where devices.id = claimed_device.id
  returning * into claimed_device;

  if previous_board_id is not null and previous_board_id <> target_board_id then
    perform public.archive_board_if_orphaned(previous_board_id);
  end if;

  insert into public.device_memberships (
    device_id,
    user_id,
    role,
    status,
    approved_by_user_id,
    approved_at
  )
  values (
    claimed_device.id,
    p_owner_user_id,
    'owner',
    'approved',
    p_owner_user_id,
    now()
  )
  on conflict (device_id, user_id) do update
  set
    role = 'owner',
    status = 'approved',
    approved_by_user_id = excluded.approved_by_user_id,
    approved_at = coalesce(public.device_memberships.approved_at, excluded.approved_at);

  insert into public.device_share_codes (device_id, code, created_by_user_id, is_active, expires_at)
  values (claimed_device.id, public.generate_share_code(), p_owner_user_id, true, null)
  on conflict (device_id) do update
  set
    code = public.generate_share_code(),
    is_active = true,
    expires_at = null,
    created_by_user_id = excluded.created_by_user_id;

  return claimed_device;
end;
$function$;

-- ---------------------------------------------------------------------------
-- restore_owned_board_to_device_from_app: clear the private credential row
-- (body otherwise identical to migration 20260412034500)
-- ---------------------------------------------------------------------------

create or replace function public.restore_owned_board_to_device_from_app(p_target_device_id uuid, p_source_board_id uuid DEFAULT NULL::uuid, p_request_id uuid DEFAULT gen_random_uuid())
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  target_device public.devices;
  source_board public.boards;
  source_truth_device public.devices;
  source_habit_era public.board_habit_eras;
  queued_command public.device_commands;
  previous_target_board_id uuid;
  resolved_source_board_id uuid;
  source_device_ids uuid[] := '{}'::uuid[];
  logical_today date;
  current_week_start date;
  today_row integer;
  board_days jsonb;
  visible_week_targets jsonb;
  settings_payload jsonb;
  is_replacement_restore boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_target_device_id) then
    raise exception 'Only the owner can restore a board to this device.';
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_target_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  resolved_source_board_id := coalesce(p_source_board_id, target_device.board_id);
  if resolved_source_board_id is null then
    raise exception 'No source board was provided for restore.';
  end if;

  select *
  into source_board
  from public.boards boards
  where boards.id = resolved_source_board_id
    and boards.owner_user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Source board not found.';
  end if;

  select *
  into source_truth_device
  from public.devices devices
  where devices.board_id = source_board.id
  order by
    case when devices.id = target_device.id then 0 else 1 end,
    greatest(
      coalesce(extract(epoch from devices.last_snapshot_at), 0),
      coalesce(extract(epoch from devices.last_seen_at), 0),
      coalesce(extract(epoch from devices.last_sync_at), 0)
    ) desc,
    devices.updated_at desc
  limit 1
  for update;

  if not found then
    raise exception 'The source board is not attached to a device.';
  end if;

  is_replacement_restore := source_truth_device.id <> target_device.id;

  select *
  into source_habit_era
  from public.board_habit_eras eras
  where eras.board_id = source_board.id
    and eras.history_era = coalesce(source_board.active_history_era, 1);

  if not found then
    raise exception 'The source board is missing its active habit history.';
  end if;

  select coalesce(array_agg(devices.id), '{}'::uuid[])
  into source_device_ids
  from public.devices devices
  where devices.board_id = source_board.id
    and devices.id <> target_device.id;

  previous_target_board_id := target_device.board_id;

  logical_today := public.logical_local_date_for_timestamp(
    now(),
    target_device.timezone,
    target_device.day_reset_time
  );
  current_week_start := public.history_week_start(logical_today, target_device.week_start);
  today_row := greatest(0, least(6, (logical_today - current_week_start)));

  select jsonb_agg(week_payload.days order by week_payload.week_index)
  into board_days
  from (
    select
      week_offsets.week_index,
      jsonb_agg(coalesce(states.is_done, false) order by day_offsets.day_index) as days
    from generate_series(0, 20) as week_offsets(week_index)
    cross join generate_series(0, 6) as day_offsets(day_index)
    left join public.device_day_states states
      on states.device_id = source_truth_device.id
     and states.history_era = coalesce(source_board.active_history_era, 1)
     and states.local_date = (
       current_week_start
       - (week_offsets.week_index * 7)
       + day_offsets.day_index
     )
    group by week_offsets.week_index
  ) as week_payload;

  select jsonb_agg(
           public.resolve_board_weekly_target_for_week(
             source_board.id,
             coalesce(source_board.active_history_era, 1),
             current_week_start - (week_offsets.week_index * 7),
             coalesce(source_habit_era.weekly_target, source_truth_device.weekly_target)
           )
           order by week_offsets.week_index
         )
  into visible_week_targets
  from generate_series(0, 20) as week_offsets(week_index);

  settings_payload := jsonb_strip_nulls(
    jsonb_build_object(
      'ambient_auto', source_truth_device.ambient_auto,
      'brightness', source_truth_device.brightness,
      'day_reset_time', target_device.day_reset_time,
      'name', coalesce(source_habit_era.habit_name, source_truth_device.name),
      'palette_custom', coalesce(source_truth_device.palette_custom, '{}'::jsonb),
      'palette_preset', source_truth_device.palette_preset,
      'reward_enabled', source_truth_device.reward_enabled,
      'reward_trigger', source_truth_device.reward_trigger,
      'reward_type', source_truth_device.reward_type,
      'timezone', target_device.timezone,
      'weekly_target', greatest(1, least(coalesce(source_habit_era.weekly_target, source_truth_device.weekly_target, 1), 7))
    )
  );

  insert into public.device_memberships (
    device_id,
    user_id,
    role,
    status,
    approved_by_user_id,
    approved_at
  )
  values (
    target_device.id,
    source_board.owner_user_id,
    'owner',
    'approved',
    source_board.owner_user_id,
    now()
  )
  on conflict (device_id, user_id) do update
  set
    role = 'owner',
    status = 'approved',
    approved_by_user_id = coalesce(public.device_memberships.approved_by_user_id, excluded.approved_by_user_id),
    approved_at = coalesce(public.device_memberships.approved_at, excluded.approved_at);

  if coalesce(array_length(source_device_ids, 1), 0) > 0 then
    insert into public.device_memberships (
      device_id,
      user_id,
      role,
      status,
      approved_by_user_id,
      approved_at,
      reminder_enabled,
      reminder_time,
      celebration_enabled,
      celebration_transition,
      celebration_transition_speed,
      celebration_dwell_seconds
    )
    select
      target_device.id,
      memberships.user_id,
      memberships.role,
      memberships.status,
      coalesce(memberships.approved_by_user_id, auth.uid()),
      coalesce(memberships.approved_at, now()),
      memberships.reminder_enabled,
      memberships.reminder_time,
      memberships.celebration_enabled,
      memberships.celebration_transition,
      memberships.celebration_transition_speed,
      memberships.celebration_dwell_seconds
    from public.device_memberships memberships
    where memberships.device_id = any(source_device_ids)
      and memberships.status = 'approved'
    on conflict (device_id, user_id) do update
    set
      role = excluded.role,
      status = 'approved',
      approved_by_user_id = excluded.approved_by_user_id,
      approved_at = coalesce(public.device_memberships.approved_at, excluded.approved_at),
      reminder_enabled = excluded.reminder_enabled,
      reminder_time = excluded.reminder_time,
      celebration_enabled = excluded.celebration_enabled,
      celebration_transition = excluded.celebration_transition,
      celebration_transition_speed = excluded.celebration_transition_speed,
      celebration_dwell_seconds = excluded.celebration_dwell_seconds;

    update public.device_memberships memberships
    set
      status = 'revoked',
      approved_by_user_id = coalesce(memberships.approved_by_user_id, auth.uid()),
      approved_at = coalesce(memberships.approved_at, now())
    where memberships.device_id = any(source_device_ids)
      and memberships.status = 'approved';

    update public.device_share_requests requests
    set
      status = 'cancelled',
      responded_at = coalesce(requests.responded_at, now()),
      approved_by_user_id = coalesce(requests.approved_by_user_id, auth.uid())
    where requests.device_id = any(source_device_ids)
      and requests.status = 'pending';

    update public.device_share_codes share_codes
    set
      is_active = false,
      expires_at = coalesce(share_codes.expires_at, now())
    where share_codes.device_id = any(source_device_ids);

    update public.device_commands commands
    set
      status = 'cancelled',
      last_error = 'Invalidated by a replacement-device restore.'
    where commands.device_id = any(source_device_ids)
      and commands.status in ('queued', 'delivered');

    update public.devices devices
    set
      board_id = null,
      recovery_state = 'needs_recovery',
      last_runtime_revision = 0,
      last_snapshot_at = null,
      last_snapshot_hash = null
    where devices.id = any(source_device_ids);

    -- R1: the credential now lives in public.device_auth_tokens. A detached
    -- source device loses both its cloud credential and its broker password.
    delete from public.device_auth_tokens tokens
    where tokens.device_id = any(source_device_ids);

    perform public.revoke_device_mqtt_credentials(source_device_id)
    from unnest(source_device_ids) as source_device_id;
  end if;

  update public.devices devices
  set
    board_id = source_board.id,
    recovery_state = 'recovering',
    name = coalesce(source_habit_era.habit_name, source_truth_device.name, devices.name),
    weekly_target = greatest(1, least(coalesce(source_habit_era.weekly_target, source_truth_device.weekly_target, devices.weekly_target, 1), 7)),
    palette_preset = coalesce(source_truth_device.palette_preset, devices.palette_preset),
    palette_custom = coalesce(source_truth_device.palette_custom, devices.palette_custom),
    reward_enabled = coalesce(source_truth_device.reward_enabled, devices.reward_enabled),
    reward_trigger = coalesce(source_truth_device.reward_trigger, devices.reward_trigger),
    reward_type = coalesce(source_truth_device.reward_type, devices.reward_type),
    brightness = coalesce(source_truth_device.brightness, devices.brightness),
    ambient_auto = coalesce(source_truth_device.ambient_auto, devices.ambient_auto)
  where devices.id = target_device.id
  returning * into target_device;

  if previous_target_board_id is not null and previous_target_board_id <> source_board.id then
    perform public.archive_board_if_orphaned(previous_target_board_id);
  end if;

  update public.boards boards
  set archived_at = null
  where boards.id = source_board.id;

  queued_command := public.queue_device_command(
    p_device_id => target_device.id,
    p_kind => 'restore_board_backup',
    p_payload => jsonb_strip_nulls(
      jsonb_build_object(
        'board_id', source_board.id,
        'board_days', coalesce(board_days, '[]'::jsonb),
        'current_week_start', current_week_start,
        'today_row', today_row,
        'week_targets', visible_week_targets,
        'settings', settings_payload,
        'history_era', coalesce(source_board.active_history_era, 1),
        'habit_started_on_local', source_habit_era.habit_started_on_local,
        'source_snapshot_revision', greatest(coalesce(source_truth_device.last_runtime_revision, 0), 0)
      )
    ),
    p_request_key => coalesce(p_request_id::text, gen_random_uuid()::text)
  );

  if is_replacement_restore then
    update public.device_onboarding_sessions sessions
    set finalized_at = coalesce(sessions.finalized_at, now())
    where sessions.user_id = auth.uid()
      and sessions.device_id = target_device.id
      and sessions.status = 'claimed'
      and sessions.flow_kind = 'onboarding'
      and sessions.finalized_at is null;
  end if;

  return jsonb_build_object(
    'board_id', source_board.id,
    'command_id', queued_command.id,
    'status', queued_command.status
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- redeem_device_onboarding_claim: do not answer "claimed" to a caller that
-- cannot present the credential the board already has
-- ---------------------------------------------------------------------------

create or replace function public.redeem_device_onboarding_claim(
  p_claim_token text,
  p_hardware_uid text,
  p_hardware_profile text default null,
  p_firmware_version text default null,
  p_name text default null,
  p_device_auth_token text default null,
  p_reset_epoch bigint default 0
)
returns public.device_onboarding_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  current_session public.device_onboarding_sessions;
  claimed_device public.devices;
  expected_device public.devices;
  target_device public.devices;
  normalized_hardware_uid text := nullif(trim(coalesce(p_hardware_uid, '')), '');
  normalized_token text := nullif(trim(coalesce(p_claim_token, '')), '');
  normalized_device_auth_token text := nullif(trim(coalesce(p_device_auth_token, '')), '');
  supplied_token_hash text;
  stored_token_hash text;
  caller_is_current_owner boolean := false;
  device_has_owner boolean := false;
  should_store_token boolean := false;
  claim_error text;
begin
  if normalized_token is null then
    raise exception 'Claim token is required.';
  end if;

  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.claim_token_hash = public.hash_claim_token(normalized_token)
    and sessions.status in ('awaiting_ap', 'awaiting_cloud')
  for update;

  if not found then
    raise exception 'Onboarding session is invalid or already used.';
  end if;

  if current_session.expires_at <= now() then
    update public.device_onboarding_sessions sessions
    set
      status = 'expired',
      last_error = coalesce(sessions.last_error, 'Session expired before the claim was redeemed.')
    where sessions.id = current_session.id
    returning * into current_session;

    return current_session;
  end if;

  if current_session.flow_kind = 'recovery' and current_session.expected_device_id is not null then
    if normalized_hardware_uid is null then
      update public.device_onboarding_sessions sessions
      set
        status = 'failed',
        last_error = 'Recovery only works on the current device. Use onboarding for replacement hardware.'
      where sessions.id = current_session.id
      returning * into current_session;

      return current_session;
    end if;

    select *
    into expected_device
    from public.devices devices
    where devices.hardware_uid = normalized_hardware_uid
    for update;

    if not found or expected_device.id <> current_session.expected_device_id then
      update public.device_onboarding_sessions sessions
      set
        status = 'failed',
        last_error = 'Recovery only works on the current device. Use onboarding for replacement hardware.'
      where sessions.id = current_session.id
      returning * into current_session;

      return current_session;
    end if;
  end if;

  if normalized_device_auth_token is not null then
    supplied_token_hash := public.hash_claim_token(normalized_device_auth_token);
  end if;

  if normalized_hardware_uid is not null then
    select *
    into target_device
    from public.devices devices
    where devices.hardware_uid = normalized_hardware_uid
    for update;

    if found then
      stored_token_hash := public.device_auth_token_hash_for(target_device.id);

      if stored_token_hash is not null and supplied_token_hash is distinct from stored_token_hash then
        -- The board already has a credential and this caller did not present
        -- it. The only caller allowed to replace it is the account that
        -- already owns the board: a board that was factory reset while
        -- offline could not report the reset, so it comes back with a new
        -- credential while the old hash is still stored. The owner could get
        -- the same result by removing the board and setting it up again, so
        -- this grants nothing new.
        select exists (
          select 1
          from public.device_memberships memberships
          where memberships.device_id = target_device.id
            and memberships.user_id = current_session.user_id
            and memberships.role = 'owner'
            and memberships.status = 'approved'
        )
        into caller_is_current_owner;

        if supplied_token_hash is null or not caller_is_current_owner then
          select exists (
            select 1
            from public.device_memberships memberships
            where memberships.device_id = target_device.id
              and memberships.role = 'owner'
              and memberships.status = 'approved'
          )
          into device_has_owner;

          update public.device_onboarding_sessions sessions
          set
            status = 'failed',
            last_error = case
              when device_has_owner then
                'This board is still linked to an earlier setup. Remove it from the account it belongs to, or factory reset it while it is online, then run setup again.'
              when target_device.account_removal_state = 'pending_device_reset' then
                'This board is still being released from its previous account. Connect it to Wi-Fi so it can finish its reset, or try setup again in a few days.'
              else
                'This board was reset while it was offline, so AddOne no longer recognises it. It is not linked to any account. It has to be registered again before it can be set up.'
            end
          where sessions.id = current_session.id
          returning * into current_session;

          return current_session;
        end if;

        should_store_token := true;
      elsif stored_token_hash is null and supplied_token_hash is not null then
        should_store_token := true;
      end if;
    end if;
  end if;

  -- A board that belongs to someone else is only handed over when the caller
  -- names the reset epoch the board reported. A wrong answer used to raise
  -- and leave the session open, so one session could try epochs without
  -- limit. Now a refusal uses the session up.
  begin
    claimed_device := public.claim_device_for_user(
      p_owner_user_id => current_session.user_id,
      p_hardware_uid => p_hardware_uid,
      p_name => p_name,
      p_hardware_profile => coalesce(nullif(trim(coalesce(p_hardware_profile, '')), ''), current_session.hardware_profile_hint),
      p_firmware_version => p_firmware_version,
      p_reset_epoch => p_reset_epoch
    );
  exception
    when raise_exception then
      claim_error := sqlerrm;

      if claim_error <> 'Device is already claimed by another owner.' then
        raise;
      end if;

      update public.device_onboarding_sessions sessions
      set
        status = 'failed',
        last_error = 'This board is linked to another account. It has to be removed from that account, or factory reset while it is online, before it can be set up again.'
      where sessions.id = current_session.id
      returning * into current_session;

      return current_session;
  end;

  update public.devices devices
  set
    timezone = coalesce(current_session.bootstrap_timezone, devices.timezone),
    day_reset_time = coalesce(current_session.bootstrap_day_reset_time, devices.day_reset_time)
  where devices.id = claimed_device.id
  returning * into claimed_device;

  if should_store_token then
    -- A newly registered credential is a new identity: it never inherits a
    -- broker password issued under the previous one.
    perform public.revoke_device_mqtt_credentials(claimed_device.id);
    perform public.store_device_auth_token_hash(claimed_device.id, supplied_token_hash);
  end if;

  update public.device_onboarding_sessions sessions
  set
    device_id = claimed_device.id,
    status = 'claimed',
    waiting_for_device_at = coalesce(sessions.waiting_for_device_at, now()),
    claimed_at = now(),
    last_error = null
  where sessions.id = current_session.id
  returning * into current_session;

  return current_session;
end;
$$;

-- ---------------------------------------------------------------------------
-- claim_device(text,text,text,bigint): closed to client roles
-- ---------------------------------------------------------------------------

revoke execute on function public.claim_device(text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.claim_device(text, text, text, bigint) to service_role;

commit;
