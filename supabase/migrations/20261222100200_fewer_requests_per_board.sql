begin;

-- Fewer and smaller requests per board, so thousands of boards fit the
-- hosting budget. Supabase bills by data sent out, and a request costs about
-- 1 KB even when it carries nothing (Docs/ops/hosting-costs.md).
--
--   1. pull_device_commands tells a board how long to wait before its next
--      idle poll (Retry-After, in seconds). The value is a setting, so load
--      can be cut for every board without new firmware:
--        update public.device_identity_settings set idle_poll_seconds = 120 where id;
--      Firmware before 2.0.0 ignores the header.
--   2. device_presence_batch takes many boards' presence in one call from the
--      gateway, instead of one call per board per minute.
--   3. broker_credential_version lets broker-password-sync ask "did anything
--      change?" every 5 s instead of downloading every board's login.

-- ---------------------------------------------------------------------------
-- 1. Idle poll interval
-- ---------------------------------------------------------------------------

alter table public.device_identity_settings
  add column if not exists idle_poll_seconds integer not null default 50
    constraint device_identity_settings_idle_poll_seconds_check check (idle_poll_seconds between 5 and 900);

comment on column public.device_identity_settings.idle_poll_seconds is
  'Seconds a board without a live connection waits between idle polls (Retry-After on pull_device_commands). The app shows a board offline 75 s after it was last seen, so values over 60 make polling boards look offline.';

-- Body otherwise identical to 20260308170000:223. Signature and grants unchanged.
create or replace function public.pull_device_commands(
  p_hardware_uid text,
  p_device_auth_token text,
  p_limit integer default 20
)
returns setof public.device_commands
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  normalized_limit integer := greatest(coalesce(p_limit, 20), 1);
begin
  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  update public.devices devices
  set
    last_seen_at = now(),
    last_sync_at = now()
  where devices.id = authenticated_device.id;

  -- PostgREST turns this setting into response headers.
  perform set_config(
    'response.headers',
    json_build_array(json_build_object('Retry-After', settings.idle_poll_seconds::text))::text,
    true
  )
  from public.device_identity_settings settings;

  return query
  with selected_commands as (
    select commands.id
    from public.device_commands commands
    where commands.device_id = authenticated_device.id
      and commands.status in ('queued', 'delivered')
    order by commands.requested_at asc
    limit normalized_limit
    for update skip locked
  )
  update public.device_commands commands
  set
    status = case when commands.status = 'queued' then 'delivered' else commands.status end,
    delivered_at = coalesce(commands.delivered_at, now())
  from selected_commands
  where commands.id = selected_commands.id
  returning commands.*;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Presence for many boards in one call
-- ---------------------------------------------------------------------------

-- p_reports: an array of the arguments of device_heartbeat, one object per
-- board. Each board's token is checked by device_heartbeat itself; one
-- refused or broken report never stops the others. Returns the board IDs
-- that were refused, which is normally an empty array.
create or replace function public.device_presence_batch(p_reports jsonb)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  report jsonb;
  refused text[] := '{}';
begin
  if jsonb_typeof(p_reports) is distinct from 'array' then
    raise exception 'Presence reports must be an array.';
  end if;

  if jsonb_array_length(p_reports) > 500 then
    raise exception 'At most 500 presence reports per call.';
  end if;

  -- In device id order, like every other writer that locks several devices.
  for report in
    select reports.value
    from jsonb_array_elements(p_reports) reports
    left join public.devices devices
      on devices.hardware_uid = reports.value ->> 'p_hardware_uid'
    order by devices.id
  loop
    begin
      perform public.device_heartbeat(
        p_hardware_uid => report ->> 'p_hardware_uid',
        p_device_auth_token => report ->> 'p_device_auth_token',
        p_firmware_version => report ->> 'p_firmware_version',
        p_hardware_profile => report ->> 'p_hardware_profile',
        p_last_sync_at => (report ->> 'p_last_sync_at')::timestamptz
      );
    exception when others then
      refused := refused || coalesce(report ->> 'p_hardware_uid', '?');
    end;
  end loop;

  return refused;
end;
$$;

revoke all on function public.device_presence_batch(jsonb) from public, anon, authenticated;
grant execute on function public.device_presence_batch(jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Did any broker login change?
-- ---------------------------------------------------------------------------

-- A hash of what list_active_device_mqtt_credentials returns, taken from that
-- function itself, so no change can be missed.
create or replace function public.broker_credential_version()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select encode(
    extensions.digest(
      convert_to(
        coalesce(
          string_agg(json_build_array(credentials.mqtt_username, credentials.mqtt_password)::text, ',' order by credentials.mqtt_username),
          ''
        ),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  )
  from public.list_active_device_mqtt_credentials() credentials;
$$;

revoke all on function public.broker_credential_version() from public, anon, authenticated;
grant execute on function public.broker_credential_version() to service_role;

commit;
