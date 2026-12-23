-- One account must not be able to fill the database or the file storage.
--
-- The app's public key is public, so anyone with an account can call the REST
-- API directly. Before this file such an account could write any number of
-- 1 MB rows to reward_artworks, any number of rows to device_day_events, texts
-- of any length to its profile and its board's reports, and any number of
-- 5 MB pictures to its folder. No app or firmware version ever did that: every
-- limit below is far above what they send. Checked against app 1.0.2, 1.1.0
-- and firmware 1.0.0 to 2.0.0.

begin;

-- ---------------------------------------------------------------------------
-- 1. Direct writes nobody uses
-- ---------------------------------------------------------------------------

-- Not used by any app, gateway or firmware version.
revoke insert, update, delete on public.reward_artworks from anon, authenticated;

-- Day events are written by the board and cloud functions only.
revoke insert, update, delete on public.device_day_events from anon, authenticated;
revoke execute on function public.record_day_state_event(uuid, date, boolean, public.device_event_source, uuid, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.record_day_state_event(uuid, date, boolean, public.device_event_source, uuid, text, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. Text lengths
-- ---------------------------------------------------------------------------

-- Arguments are pairs: column name, most characters kept. Longer text is cut,
-- not refused, so a board or an app is never stopped by it.
create or replace function public.clip_long_text()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  row_data jsonb := to_jsonb(new);
  clipped jsonb := '{}'::jsonb;
  column_name text;
  max_length integer;
  i integer := 0;
begin
  while i < tg_nargs loop
    column_name := tg_argv[i];
    max_length := tg_argv[i + 1]::integer;

    if char_length(row_data ->> column_name) > max_length then
      clipped := clipped || jsonb_build_object(column_name, left(row_data ->> column_name, max_length));
    end if;

    i := i + 2;
  end loop;

  if clipped <> '{}'::jsonb then
    new := jsonb_populate_record(new, clipped);
  end if;

  return new;
end;
$$;

comment on function public.clip_long_text() is
  'Trigger only. Cuts the named columns to the given number of characters. Named clip_* so it runs before the other triggers of a table.';

revoke all on function public.clip_long_text() from public, anon, authenticated;

create or replace trigger clip_long_text
before insert or update of display_name, first_name, last_name on public.profiles
for each row execute function public.clip_long_text('display_name', '120', 'first_name', '60', 'last_name', '60');

create or replace trigger clip_long_text
before insert or update of name, firmware_version, hardware_profile on public.devices
for each row execute function public.clip_long_text('name', '120', 'firmware_version', '64', 'hardware_profile', '64');

create or replace trigger clip_long_text
before insert or update of habit_name, daily_minimum on public.board_habit_eras
for each row execute function public.clip_long_text('habit_name', '120', 'daily_minimum', '500');

create or replace trigger clip_long_text
before insert or update of last_error on public.device_commands
for each row execute function public.clip_long_text('last_error', '500');

create or replace trigger clip_long_text
before insert or update of hardware_profile_hint, last_error on public.device_onboarding_sessions
for each row execute function public.clip_long_text('hardware_profile_hint', '64', 'last_error', '500');

create or replace trigger clip_long_text
before insert or update on public.device_firmware_ota_events
for each row execute function public.clip_long_text('failure_code', '64', 'failure_detail', '500', 'firmware_version', '64');

create or replace trigger clip_long_text
before insert or update on public.device_firmware_ota_statuses
for each row execute function public.clip_long_text('last_failure_code', '64', 'last_failure_detail', '500', 'reported_firmware_version', '64');

create or replace trigger clip_long_text
before insert or update of last_error on public.device_firmware_update_requests
for each row execute function public.clip_long_text('last_error', '500');

create or replace trigger clip_long_text
before insert or update on public.account_deletion_requests
for each row execute function public.clip_long_text('note', '2000', 'source', '64');

create or replace trigger clip_long_text
before insert or update on public.profile_legal_acceptances
for each row execute function public.clip_long_text('terms_version', '64', 'privacy_version', '64', 'source', '64');

create or replace trigger clip_long_text
before insert or update of source on public.email_preferences
for each row execute function public.clip_long_text('source', '64');

-- Values that would be wrong when cut are refused. NOT VALID: rows from before
-- are left alone.
alter table public.profiles drop constraint if exists profiles_avatar_url_length;
alter table public.profiles
  add constraint profiles_avatar_url_length check (char_length(avatar_url) <= 2048) not valid;

alter table public.device_commands drop constraint if exists device_commands_request_key_length;
alter table public.device_commands
  add constraint device_commands_request_key_length check (char_length(request_key) <= 300) not valid;

alter table public.device_day_events drop constraint if exists device_day_events_event_id_length;
alter table public.device_day_events
  add constraint device_day_events_event_id_length check (char_length(device_event_id) <= 300) not valid;

-- ---------------------------------------------------------------------------
-- 3. Rows per hour
-- ---------------------------------------------------------------------------

create index if not exists device_day_events_device_created_idx
  on public.device_day_events (device_id, created_at desc);

-- Counts what is stored, so it holds for every way in.
create or replace function public.limit_device_day_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (
    select count(*)
    from public.device_day_events events
    where events.device_id = new.device_id
      and events.created_at > now() - interval '1 hour'
  ) >= 600 then
    raise exception 'Too many day changes for this board in the last hour. Try again later.';
  end if;

  return new;
end;
$$;

revoke all on function public.limit_device_day_events() from public, anon, authenticated;

create or replace trigger limit_device_day_events
before insert on public.device_day_events
for each row execute function public.limit_device_day_events();

-- An update sends about ten of these.
create or replace function public.limit_device_firmware_ota_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (
    select count(*)
    from public.device_firmware_ota_events events
    where events.device_id = new.device_id
      and events.reported_at > now() - interval '1 hour'
  ) >= 300 then
    raise exception 'Too many update reports from this board in the last hour.';
  end if;

  return new;
end;
$$;

revoke all on function public.limit_device_firmware_ota_events() from public, anon, authenticated;

create or replace trigger limit_device_firmware_ota_events
before insert on public.device_firmware_ota_events
for each row execute function public.limit_device_firmware_ota_events();

-- Someone setting up boards starts a few of these an hour.
create or replace function public.limit_device_onboarding_sessions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('addone.onboarding-sessions.' || new.user_id::text, 0));

  if (
    select count(*)
    from public.device_onboarding_sessions sessions
    where sessions.user_id = new.user_id
      and sessions.created_at > now() - interval '1 hour'
  ) >= 60 then
    raise exception 'Too many board setups were started in the last hour. Try again later.';
  end if;

  return new;
end;
$$;

revoke all on function public.limit_device_onboarding_sessions() from public, anon, authenticated;

create or replace trigger limit_device_onboarding_sessions
before insert on public.device_onboarding_sessions
for each row execute function public.limit_device_onboarding_sessions();

-- ---------------------------------------------------------------------------
-- 4. One picture per account
-- ---------------------------------------------------------------------------

-- Every app version uploads to <user id>/avatar and replaces it. The bucket
-- already refuses files over 5 MB.
drop policy if exists "users insert own profile avatars" on storage.objects;
create policy "users insert own profile avatars"
on storage.objects for insert to authenticated
with check (bucket_id = 'profile-avatars' and name = auth.uid()::text || '/avatar');

drop policy if exists "users update own profile avatars" on storage.objects;
create policy "users update own profile avatars"
on storage.objects for update to authenticated
using (bucket_id = 'profile-avatars' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'profile-avatars' and name = auth.uid()::text || '/avatar');

commit;
