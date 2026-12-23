-- Follow-ups landed during ultrareview 2026-04-19.

-- ─── Fix #1: retention must not delete still-queued commands ───
-- Original purge_aged_device_commands() deletes ALL device_commands rows
-- older than 7 days, including status='queued' rows for devices that have
-- been offline for >7 days. When the device finally reconnects, its queued
-- commands are gone — silent loss. Fix: only purge terminal-status rows
-- (delivered/applied/failed/cancelled). Queued rows survive until they
-- transition.
create or replace function public.purge_aged_device_commands()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.device_commands
  where requested_at < now() - interval '7 days'
    and status in ('delivered', 'applied', 'failed', 'cancelled');
end;
$$;

comment on function public.purge_aged_device_commands is
  'Theme 8.3 retention. Deletes terminal-status device_commands older than 7 days. Queued rows are preserved indefinitely so an offline-for-7d+ device can still pick up its commands on reconnect.';

-- ─── Fix #2: clear placeholder idTBD App Store URL ───
-- Original seed inserted https://apps.apple.com/app/idTBD which would
-- 404 if the kill-switch fires before the owner backfills the real ID.
-- Set to NULL until owner runs the bump documented in
-- launch-preflight-checklist.md §A.5.
update public.app_release_gates
  set app_store_url = null
  where platform = 'ios'
    and app_store_url = 'https://apps.apple.com/app/idTBD';

-- Android Play Store URL has a real package name placeholder
-- (app.justadd.one) that resolves to a Play Store search if the package
-- doesn't exist yet — less broken than idTBD, but still nullable until
-- the owner confirms the real package name.
update public.app_release_gates
  set app_store_url = null
  where platform = 'android'
    and app_store_url = 'https://play.google.com/store/apps/details?id=app.justadd.one';
