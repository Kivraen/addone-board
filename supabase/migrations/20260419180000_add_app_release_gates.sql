-- App release floor + kill-switch (Theme 5.5).
-- One row per platform. Anon-readable; only service_role writes.
-- The app fetches this on boot and forces an App Store upgrade if the
-- installed version is below `min_version`. Lets us pull a regressed
-- build out of the field without waiting on Apple takedown / expedited.

create table if not exists public.app_release_gates (
  platform text primary key check (platform in ('ios', 'android')),
  min_version text not null,
  force_update_message text,
  app_store_url text,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id)
);

comment on table public.app_release_gates is
  'Per-platform release floor for forced upgrade gating. Read by the client at boot.';
comment on column public.app_release_gates.min_version is
  'Minimum acceptable installed version (semver). Builds below this are forced to upgrade.';
comment on column public.app_release_gates.force_update_message is
  'Optional message shown on the forced-update screen.';
comment on column public.app_release_gates.app_store_url is
  'Deep link to the App Store / Play Store listing for this platform.';

alter table public.app_release_gates enable row level security;

drop policy if exists "anyone can read app release gates" on public.app_release_gates;
create policy "anyone can read app release gates"
  on public.app_release_gates
  for select
  using (true);

-- Seed safe defaults: floor at 0.0.0 means "no gate" (every shipped build passes).
-- Owner bumps these via the Supabase dashboard when a regression needs killing.
insert into public.app_release_gates (platform, min_version, app_store_url)
values
  ('ios', '0.0.0', 'https://apps.apple.com/app/idTBD'),
  ('android', '0.0.0', 'https://play.google.com/store/apps/details?id=app.justadd.one')
on conflict (platform) do nothing;
