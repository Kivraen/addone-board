begin;

-- R2 (board identity), Phase A: tables, settings and new columns.
-- Design: Docs/plans/r2-board-identity-design.md, sections 2 ("Server"), 5
-- (backfill) and 6 (SQL checklist).
--
--   * device_identities: one proof key per board. Private, like
--     device_auth_tokens (20261212100000:26-38).
--   * device_identity_events: append-only record of identity state changes.
--     Limits count successes from here. Never holds a key, token, proof or
--     email. Purged after 90 days by pg_cron.
--   * device_health: storage usage the heartbeat reports.
--   * device_identity_settings: one row of switches and limits.
--   * devices.reclaim_user_id: the account that may take an ownerless board
--     back without binding. Blanked for viewers.
--   * device_onboarding_sessions.bound_hardware_uid / bound_at.
--   * The owner-delete policy on devices is dropped.

-- ---------------------------------------------------------------------------
-- device_identities
-- ---------------------------------------------------------------------------

create table if not exists public.device_identities (
  device_id uuid primary key references public.devices(id) on delete cascade,
  proof_alg text not null check (proof_alg in ('hmac-sha256-v1')),
  proof_key bytea not null check (octet_length(proof_key) = 32),
  uid_kind text not null check (uid_kind in ('fingerprint', 'legacy_mac')),
  origin text not null check (origin in ('self_registered', 'legacy_enrolled', 'legacy_claim_enrolled', 'legacy_replaced')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_reason text check (revoked_reason is null or length(revoked_reason) <= 500)
);

comment on table public.device_identities is
  'R2. Each board''s proof key (scheme hmac-sha256-v1). Private: only SECURITY DEFINER functions touch it. Ownership lives in device_memberships; removal, account deletion and factory reset never touch this table.';

alter table public.device_identities enable row level security;
revoke all on table public.device_identities from public, anon, authenticated, service_role;

drop trigger if exists set_device_identities_updated_at on public.device_identities;
create trigger set_device_identities_updated_at
before update on public.device_identities
for each row
execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- device_identity_events (append-only)
-- ---------------------------------------------------------------------------

create table if not exists public.device_identity_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  kind text not null check (kind in (
    'registered', 'claim', 'enrolled', 'conflict', 'key_replaced',
    'revoked', 'released', 'global_alert', 'global_cap', 'key_forgotten'
  )),
  device_id uuid,
  hardware_uid text,
  user_id uuid,
  -- Operator reason for 'revoked' and 'released' only. Never a key, token,
  -- proof or email.
  note text check (note is null or length(note) <= 500)
);

comment on table public.device_identity_events is
  'R2. Append-only record of board identity state changes (registrations, claims, enrolments, conflicts, key replacements, revocations, releases, global alert and cap). Registration and claim limits count successes from here, by user_id. device_id and user_id carry no foreign key so the record outlives the rows. Rows older than 90 days are purged daily.';

create index if not exists device_identity_events_user_kind_created_idx
  on public.device_identity_events (user_id, kind, created_at);
create index if not exists device_identity_events_device_kind_created_idx
  on public.device_identity_events (device_id, kind, created_at);
create index if not exists device_identity_events_kind_created_idx
  on public.device_identity_events (kind, created_at);

alter table public.device_identity_events enable row level security;
revoke all on table public.device_identity_events from public, anon, authenticated, service_role;
grant select on table public.device_identity_events to service_role;

drop policy if exists "device_identity_events_select_for_service_role" on public.device_identity_events;
create policy "device_identity_events_select_for_service_role"
on public.device_identity_events
for select
to service_role
using (true);

create or replace function public.guard_device_identity_events_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'device_identity_events is append-only.'
    using errcode = '42501';
end;
$$;

revoke all on function public.guard_device_identity_events_append_only() from public, anon, authenticated, service_role;

drop trigger if exists device_identity_events_append_only on public.device_identity_events;
create trigger device_identity_events_append_only
before update on public.device_identity_events
for each row
execute function public.guard_device_identity_events_append_only();

-- Internal writer. Every event row goes through here.
create or replace function public.record_device_identity_event(
  p_kind text,
  p_device_id uuid,
  p_hardware_uid text,
  p_user_id uuid,
  p_note text default null
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.device_identity_events (kind, device_id, hardware_uid, user_id, note)
  values (p_kind, p_device_id, p_hardware_uid, p_user_id, left(p_note, 500));
$$;

revoke all on function public.record_device_identity_event(text, uuid, text, uuid, text) from public, anon, authenticated, service_role;

-- 90-day retention, scheduled like the other purge jobs
-- (20260419190000_retention_pg_cron.sql).
create or replace function public.purge_aged_device_identity_events()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_count integer := 0;
begin
  delete from public.device_identity_events events
  where events.created_at < now() - interval '90 days';

  get diagnostics removed_count = row_count;
  return removed_count;
end;
$$;

comment on function public.purge_aged_device_identity_events() is
  'R2 retention. Runs daily via pg_cron; deletes device identity events older than 90 days.';

revoke all on function public.purge_aged_device_identity_events() from public, anon, authenticated;
grant execute on function public.purge_aged_device_identity_events() to service_role;

do $$
declare
  existing_job bigint;
begin
  select jobid into existing_job from cron.job where jobname = 'addone-purge-device-identity-events';
  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;
end $$;

select cron.schedule(
  'addone-purge-device-identity-events',
  '45 2 * * *',
  $$select public.purge_aged_device_identity_events()$$
);

-- ---------------------------------------------------------------------------
-- device_health
-- ---------------------------------------------------------------------------

create table if not exists public.device_health (
  device_id uuid primary key references public.devices(id) on delete cascade,
  nvs_used_entries integer,
  nvs_free_entries integer,
  reported_at timestamptz not null default now()
);

comment on table public.device_health is
  'R2. Storage usage (nvs_get_stats) each board reports in its heartbeat, to see an automatic storage erase coming.';

alter table public.device_health enable row level security;
revoke all on table public.device_health from public, anon, authenticated, service_role;
grant select on table public.device_health to service_role;

drop policy if exists "device_health_select_for_service_role" on public.device_health;
create policy "device_health_select_for_service_role"
on public.device_health
for select
to service_role
using (true);

-- ---------------------------------------------------------------------------
-- device_identity_settings (one row)
-- ---------------------------------------------------------------------------

create table if not exists public.device_identity_settings (
  id boolean primary key default true check (id),
  self_registration_enabled boolean not null default true,
  broker_login_for_self_registered_enabled boolean not null default false,
  legacy_ownerless_claim_enabled boolean not null default false,
  max_registrations_per_account_30d integer not null default 5 check (max_registrations_per_account_30d >= 0),
  max_owned_devices_per_account integer not null default 10 check (max_owned_devices_per_account >= 0),
  max_claims_per_account_24h integer not null default 20 check (max_claims_per_account_24h >= 0),
  global_registration_alert_24h integer not null default 300 check (global_registration_alert_24h >= 0),
  global_registration_cap_24h integer not null default 3000 check (global_registration_cap_24h >= 0),
  global_cap_exempt_account_age_days integer not null default 30 check (global_cap_exempt_account_age_days >= 0),
  enrolment_min_token_age_hours integer not null default 24 check (enrolment_min_token_age_hours >= 0),
  identity_min_firmware_version text,
  debug_proof_echo boolean not null default false,
  updated_at timestamptz not null default now()
);

comment on table public.device_identity_settings is
  'R2. One row of board identity switches and limits. self_registration_enabled is an emergency switch (normal operation never touches it); the global cap clears by itself as its 24-hour window moves. debug_proof_echo is for the dev project only.';

insert into public.device_identity_settings (id) values (true)
on conflict (id) do nothing;

drop trigger if exists set_device_identity_settings_updated_at on public.device_identity_settings;
create trigger set_device_identity_settings_updated_at
before update on public.device_identity_settings
for each row
execute function public.set_updated_at();

alter table public.device_identity_settings enable row level security;
revoke all on table public.device_identity_settings from public, anon, authenticated, service_role;
grant select, update on table public.device_identity_settings to service_role;

drop policy if exists "device_identity_settings_service_role" on public.device_identity_settings;
create policy "device_identity_settings_service_role"
on public.device_identity_settings
for all
to service_role
using (true)
with check (true);

create or replace function public.device_identity_current_settings()
returns public.device_identity_settings
language sql
stable
security definer
set search_path = public
as $$
  select settings.*
  from public.device_identity_settings settings
  where settings.id;
$$;

revoke all on function public.device_identity_current_settings() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- devices.reclaim_user_id, with the one-time backfill (section 5)
-- ---------------------------------------------------------------------------

alter table public.devices
  add column if not exists reclaim_user_id uuid null references auth.users(id) on delete set null;

comment on column public.devices.reclaim_user_id is
  'R2. The account that may claim this ownerless board back without a bound session: the approved owner at removal, or the account operator_release_device names. Cleared by any successful claim. Blanked for viewers.';

-- Removed boards: the most recently revoked owner membership, unless that
-- user has an open account deletion request. This is the only
-- place a revoked membership is used. Kept as a function (no API role can
-- run it) so the rule can be tested; it runs once here.
create or replace function public.backfill_device_reclaim_user_ids()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  updated_count integer := 0;
begin
  -- The most recently revoked owner membership of each removed board (the
  -- account that removed it). If that account has an open deletion request
  -- the board stays without a reclaim account; an earlier owner is never
  -- picked instead.
  with candidates as (
    select distinct on (devices.id)
      devices.id as device_id,
      memberships.user_id
    from public.devices devices
    join public.device_memberships memberships
      on memberships.device_id = devices.id
     and memberships.role = 'owner'
     and memberships.status = 'revoked'
    where devices.account_removal_state = 'removed'
      and devices.reclaim_user_id is null
      and not exists (
        select 1
        from public.device_memberships approved
        where approved.device_id = devices.id
          and approved.role = 'owner'
          and approved.status = 'approved'
      )
    order by devices.id, memberships.updated_at desc, memberships.created_at desc, memberships.id
  )
  update public.devices devices
  set reclaim_user_id = candidates.user_id
  from candidates
  where devices.id = candidates.device_id
    and exists (select 1 from auth.users users where users.id = candidates.user_id)
    and not exists (
      select 1
      from public.account_deletion_requests requests
      where requests.user_id = candidates.user_id
        and requests.status in ('pending', 'in_review')
    );

  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;

revoke all on function public.backfill_device_reclaim_user_ids() from public, anon, authenticated, service_role;

do $$
begin
  raise notice 'R2 backfill: reclaim_user_id set on % removed board(s).', public.backfill_device_reclaim_user_ids();
end;
$$;

-- ---------------------------------------------------------------------------
-- device_auth_tokens: when the current credential was installed
-- ---------------------------------------------------------------------------
--
-- A key may be enrolled for a board with no identity only once the board's
-- current credential is at least enrolment_min_token_age_hours old. A
-- credential installed by someone racing the owner's setup session is
-- replaced as soon as the owner sets the board up again, long before it is
-- that old, so it can never be used to pin a key.
--
-- token_installed_at is set on insert and whenever the hash changes, by a
-- trigger, so no write path can replace the hash without resetting it.
-- Existing rows keep their last update time.

alter table public.device_auth_tokens
  add column if not exists token_installed_at timestamptz;

update public.device_auth_tokens
set token_installed_at = coalesce(updated_at, created_at, now())
where token_installed_at is null;

alter table public.device_auth_tokens
  alter column token_installed_at set default now(),
  alter column token_installed_at set not null;

create or replace function public.set_device_auth_token_installed_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.token_hash is distinct from old.token_hash then
    new.token_installed_at := now();
  else
    new.token_installed_at := old.token_installed_at;
  end if;
  return new;
end;
$$;

revoke all on function public.set_device_auth_token_installed_at() from public, anon, authenticated, service_role;

drop trigger if exists set_device_auth_token_installed_at on public.device_auth_tokens;
create trigger set_device_auth_token_installed_at
before insert or update on public.device_auth_tokens
for each row execute function public.set_device_auth_token_installed_at();

-- True when the board has a stored credential installed long enough ago for
-- a key to be enrolled under it.
create or replace function public.device_auth_token_is_aged_for_enrolment(p_device_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select tokens.token_installed_at <= now() - make_interval(hours => settings.enrolment_min_token_age_hours)
    from public.device_auth_tokens tokens, public.device_identity_settings settings
    where tokens.device_id = p_device_id
      and settings.id
  ), false);
$$;

revoke all on function public.device_auth_token_is_aged_for_enrolment(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- device_onboarding_sessions: binding to one board
-- ---------------------------------------------------------------------------

alter table public.device_onboarding_sessions
  add column if not exists bound_hardware_uid text null,
  add column if not exists bound_at timestamptz null;

comment on column public.device_onboarding_sessions.bound_hardware_uid is
  'R2. The board ID the setup client read from the board (bind_device_onboarding_session). A claim that gives a board with an identity a new owner requires it.';

-- ---------------------------------------------------------------------------
-- No direct delete of a device row by its owner
-- ---------------------------------------------------------------------------

drop policy if exists "devices_delete_for_owner" on public.devices;

-- ---------------------------------------------------------------------------
-- devices(device_memberships): viewers also get reclaim_user_id blanked
-- (body otherwise identical to 20261212101000)
-- ---------------------------------------------------------------------------

create or replace function public.devices(membership public.device_memberships)
returns setof public.devices
language plpgsql
stable
security definer
set search_path = public
rows 1
as $$
declare
  device_row public.devices;
begin
  select *
  into device_row
  from public.devices devices
  where devices.id = membership.device_id;

  if not found then
    return;
  end if;

  if public.is_device_owner(device_row.id) then
    return next device_row;
    return;
  end if;

  -- Approved members only (the default arguments of is_device_member).
  if not public.is_device_member(device_row.id) then
    return;
  end if;

  -- Viewer: display fields only. Identity, claim, reset and removal state are
  -- blanked to the values a healthy, never-reset board would show.
  device_row.hardware_uid := null;
  device_row.device_auth_token_hash := null;
  device_row.reset_epoch := 0;
  device_row.recovery_state := 'ready';
  device_row.last_factory_reset_at := null;
  device_row.account_removal_state := 'active';
  device_row.account_removal_mode := null;
  device_row.account_removal_requested_at := null;
  device_row.account_removal_deadline_at := null;
  device_row.account_removal_completed_at := null;
  device_row.account_removal_completion := null;
  device_row.reclaim_user_id := null;

  return next device_row;
end;
$$;

revoke all on function public.devices(public.device_memberships) from public, anon;
grant execute on function public.devices(public.device_memberships) to authenticated, service_role;

commit;
