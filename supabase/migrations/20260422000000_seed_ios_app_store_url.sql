-- Seed the real iOS App Store URL once v1.0 is live on the Store.
-- Prior migration (20260419200000) set app_store_url to NULL while the
-- ASC record was still at idTBD. On 2026-04-22 v1.0 went Live on ASC
-- Apple ID 6762540115, so the kill-switch can now deep-link directly to
-- the Store listing if min_version is bumped above the installed build.

update public.app_release_gates
  set app_store_url = 'https://apps.apple.com/app/id6762540115'
  where platform = 'ios';
