begin;

-- Second security review, N4 (all or nothing): the legacy bridge
-- (20261215106000) refuses to run when two devices carry one board with
-- different approved viewers, because the projection would merge them. That
-- check runs here first, before anything of C1 exists, so a database where
-- the bridge would refuse gets none of C1. The same query is in
-- supabase/preflight/c1_production_counts.sql, to count on production before
-- deploying. The bridge checks again when it runs; until it has copied the
-- share-code links, no C1 trigger changes a viewer row (community_bridge_done).
do $$
declare
  conflicting_boards integer;
begin
  with owned_devices as (
    select devices.id as device_id, devices.board_id
    from public.devices devices
    where devices.board_id is not null
      and exists (
        select 1 from public.device_memberships owners
        where owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved'
      )
  ),
  per_device as (
    select owned_devices.board_id, owned_devices.device_id,
           coalesce(array_agg(viewers.user_id order by viewers.user_id) filter (where viewers.user_id is not null), '{}'::uuid[]) as viewer_ids
    from owned_devices
    left join public.device_memberships viewers
      on viewers.device_id = owned_devices.device_id
     and viewers.role = 'viewer'
     and viewers.status = 'approved'
    group by owned_devices.board_id, owned_devices.device_id
  )
  select count(*) into conflicting_boards
  from (
    select per_device.board_id
    from per_device
    group by per_device.board_id
    having count(distinct per_device.viewer_ids) > 1
  ) conflicts;

  if conflicting_boards > 0 then
    raise exception 'C1 refused before applying anything: % board(s) are carried by several devices with different viewers. Resolve them first (supabase/preflight/c1_production_counts.sql).', conflicting_boards;
  end if;
end;
$$;

-- C1 (community first version, Docs/plans/community-v1-design.md): one row of
-- community switches and limits, and the rate-limit log.
--
-- Every provisional answer in the design and every rate limit lives in
-- public.community_settings, so changing one is an UPDATE of this row, not a
-- new migration. Only the service role reads or writes it; the functions that
-- need a value call public.community_current_settings().
--
-- public.community_actions is the rate-limit log: one row per counted action
-- (search, Everyone page, follow or request, report, handle attempt, flash
-- setting change, a read of the boards one follows). It is
-- purged after community_actions_retention (30 days) by a daily pg_cron job.
-- No client can read or write either table.

create table if not exists public.community_settings (
  id boolean primary key default true check (id),

  -- Provisional answer 2: a board switched to Private keeps its approved
  -- followers (the owner can remove them all with remove_all_board_followers).
  private_keeps_followers boolean not null default true,
  -- Provisional answer 3: a new follow (follow_person, approve_follow_request)
  -- needs a joined follower. Existing viewers keep access; share codes
  -- (provisional answer 6) are the legacy path and are not affected.
  require_joined_follower boolean not null default true,
  -- Provisional answer 4: the most boards one account can follow.
  max_following_boards integer not null default 100 check (max_following_boards >= 0),
  -- Provisional answer 5: quiet hours for flashes at the recipient board.
  -- devices.flash_quiet_hours is the per-board switch (default on). This
  -- global switch is OFF in C1 so nothing changes for anyone before the app
  -- that shows the setting ships (C7); turn it on then.
  flash_quiet_hours_enforced boolean not null default false,
  flash_quiet_start time not null default '22:00',
  flash_quiet_end time not null default '07:00',
  -- Provisional answer 6: share codes keep working (app v1.0.2).
  share_codes_enabled boolean not null default true,
  -- Provisional answer 8: one email to support per report (queued in
  -- user_reports.notify_state; nothing sends it yet), plus the automatic hide.
  report_email_per_report boolean not null default true,
  report_auto_hide_reporters integer not null default 3 check (report_auto_hide_reporters >= 1),
  report_auto_hide_window interval not null default interval '14 days',
  -- Security review finding 4: only joined, active reporters whose account is
  -- at least this old (and who are not blocked by the person) count towards
  -- the automatic hide, and the hide lasts report_auto_hide_duration pending
  -- review; it lifts by itself unless a moderator confirmed it.
  report_min_reporter_account_age interval not null default interval '7 days',
  report_auto_hide_duration interval not null default interval '7 days',
  -- Second review (original 4): a reporter who counted towards an automatic
  -- hide that ended unconfirmed does not count against the same person
  -- again for this long.
  report_reporter_cooldown interval not null default interval '90 days',
  -- Provisional answer 9: avatars shown in Everyone and search.
  show_avatars_in_listings boolean not null default true,
  -- Security review finding 2: an avatar is shown to other people only when
  -- the whole stored URL is this project's own public URL of that person's
  -- photo: avatar_public_url_prefix || user_id || '/avatar', optionally
  -- followed by the app's cache key '?v=<digits>'. Set it per environment to
  -- 'https://<project-ref>.supabase.co/storage/v1/object/public/profile-avatars/'
  -- (Docs/ops/env-matrix.md). While it is null no avatar is shown to anyone
  -- but the person themself.
  --
  -- Second review: only this project's own storage host is accepted, that
  -- is a Supabase project host (20 lower-case letters and digits, then
  -- .supabase.co), or the host named in avatar_custom_domain (a custom domain
  -- for the same project, set on purpose first). Any other host, http, a
  -- port or a path other than the profile-avatars bucket is refused when the
  -- setting is saved.
  avatar_custom_domain text check (
    avatar_custom_domain is null
    or avatar_custom_domain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
  ),
  avatar_public_url_prefix text,
  constraint community_settings_avatar_public_url_prefix_check check (
    avatar_public_url_prefix is null
    or avatar_public_url_prefix ~ '^https://[a-z0-9]{20}[.]supabase[.]co/storage/v1/object/public/profile-avatars/$'
    or (
      avatar_custom_domain is not null
      and avatar_public_url_prefix = 'https://' || avatar_custom_domain || '/storage/v1/object/public/profile-avatars/'
    )
  ),

  -- Rate limits (design, "Rate limits").
  search_per_hour integer not null default 120 check (search_per_hour >= 0),
  everyone_pages_per_hour integer not null default 200 check (everyone_pages_per_hour >= 0),
  follow_actions_per_day integer not null default 100 check (follow_actions_per_day >= 0),
  max_pending_outgoing_requests integer not null default 100 check (max_pending_outgoing_requests >= 0),
  decline_cooldown interval not null default interval '30 days',
  handle_change_interval interval not null default interval '30 days',
  -- Not in the design: join_community and update_community_profile answer
  -- "handle unavailable", which tells whether some account uses a handle.
  -- This bounds how fast anyone can probe for handles.
  handle_attempts_per_hour integer not null default 30 check (handle_attempts_per_hour >= 0),
  handle_hold_after_deletion interval not null default interval '30 days',
  reports_per_day integer not null default 10 check (reports_per_day >= 0),
  -- Security review finding 9: each flash-setting change rewrites a viewer
  -- row (and sends a Realtime event), so set_follow_flash is limited.
  flash_setting_changes_per_hour integer not null default 60 check (flash_setting_changes_per_hour >= 0),
  -- Second review, N2: community follows are read through
  -- list_following_boards (no Realtime), which the app refreshes. 360 an
  -- hour is one call every 10 seconds.
  following_board_reads_per_hour integer not null default 360 check (following_board_reads_per_hour >= 0),
  community_actions_retention interval not null default interval '30 days',

  -- Flash limits (design, data model 7).
  flash_max_recipients_per_completion integer not null default 100 check (flash_max_recipients_per_completion >= 0),
  flash_max_per_recipient_per_day integer not null default 20 check (flash_max_per_recipient_per_day >= 0),

  -- Page sizes.
  everyone_page_size integer not null default 30 check (everyone_page_size between 1 and 100),
  search_page_size integer not null default 20 check (search_page_size between 1 and 50),

  -- Second review, N4: set by community_bridge_legacy_relationships when it
  -- has copied the share-code links. Until then the projection
  -- (sync_board_grants) and the C1 triggers on devices, memberships and
  -- profiles change no viewer row, so a C1 file applied before the bridge
  -- cannot revoke a share-code viewer.
  legacy_bridge_completed_at timestamptz,

  updated_at timestamptz not null default now()
);

comment on table public.community_settings is
  'C1. One row of community switches, provisional answers and limits (Docs/plans/community-v1-design.md). Service role only. Change a value with an UPDATE; every community function reads it through community_current_settings().';

insert into public.community_settings (id) values (true)
on conflict (id) do nothing;

drop trigger if exists set_community_settings_updated_at on public.community_settings;
create trigger set_community_settings_updated_at
before update on public.community_settings
for each row
execute function public.set_updated_at();

alter table public.community_settings enable row level security;
revoke all on table public.community_settings from public, anon, authenticated, service_role;
grant select, update on table public.community_settings to service_role;

drop policy if exists "community_settings_service_role" on public.community_settings;
create policy "community_settings_service_role"
on public.community_settings
for all
to service_role
using (true)
with check (true);

create or replace function public.community_current_settings()
returns public.community_settings
language sql
stable
security definer
set search_path = public
as $$
  select settings
  from public.community_settings settings
  where settings.id = true;
$$;

revoke all on function public.community_current_settings() from public, anon, authenticated;
grant execute on function public.community_current_settings() to service_role;

-- N4: true once the legacy bridge has run (see legacy_bridge_completed_at).
create or replace function public.community_bridge_done()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select settings.legacy_bridge_completed_at is not null from public.community_settings settings where settings.id = true),
    false
  );
$$;

revoke all on function public.community_bridge_done() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Rate-limit log
-- ---------------------------------------------------------------------------

create table if not exists public.community_actions (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null check (action in ('search', 'everyone_page', 'follow', 'report', 'handle', 'flash_setting', 'following_boards')),
  created_at timestamptz not null default now()
);

create index if not exists community_actions_user_action_created_idx
  on public.community_actions (user_id, action, created_at desc);

create index if not exists community_actions_created_idx
  on public.community_actions (created_at);

comment on table public.community_actions is
  'C1. Rate-limit log for community actions. Written only by community functions; purged after community_settings.community_actions_retention. No client access.';

alter table public.community_actions enable row level security;
revoke all on table public.community_actions from public, anon, authenticated;
revoke all on sequence public.community_actions_id_seq from public, anon, authenticated;

-- Counts and records one action for p_user_id. Returns false, and records
-- nothing, when the user already has p_limit actions of this kind inside
-- p_window. A transaction-level advisory lock per user and action serialises
-- the count and the insert, so parallel calls cannot all slip under the
-- limit.
create or replace function public.community_take_action(
  p_user_id uuid,
  p_action text,
  p_limit integer,
  p_window interval
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_user_id is null then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('addone.community-action.' || p_action || '.' || p_user_id::text, 0));

  if (
    select count(*)
    from public.community_actions actions
    where actions.user_id = p_user_id
      and actions.action = p_action
      and actions.created_at > now() - p_window
  ) >= greatest(coalesce(p_limit, 0), 0) then
    return false;
  end if;

  insert into public.community_actions (user_id, action)
  values (p_user_id, p_action);

  return true;
end;
$$;

revoke all on function public.community_take_action(uuid, text, integer, interval) from public, anon, authenticated;

create or replace function public.purge_aged_community_actions()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  delete from public.community_actions actions
  where actions.created_at < now() - coalesce(
    (select settings.community_actions_retention from public.community_settings settings where settings.id),
    interval '30 days'
  );
  get diagnostics removed = row_count;
  return removed;
end;
$$;

comment on function public.purge_aged_community_actions() is
  'C1 retention. Runs daily via pg_cron; deletes community_actions rows older than community_settings.community_actions_retention.';

revoke all on function public.purge_aged_community_actions() from public, anon, authenticated;
grant execute on function public.purge_aged_community_actions() to service_role;

do $$
declare
  existing_job bigint;
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed; addone-purge-community-actions was not scheduled.';
    return;
  end if;

  select jobid into existing_job from cron.job where jobname = 'addone-purge-community-actions';
  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;

  perform cron.schedule(
    'addone-purge-community-actions',
    '30 2 * * *',
    'select public.purge_aged_community_actions()'
  );
end;
$$;

commit;
