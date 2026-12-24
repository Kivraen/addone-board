-- An automatic hide lasted 7 days and then ended by itself, looked at or not. Now
-- 90 days, and the hourly report mail names it (_shared/report-email.ts). It still
-- ends one day.
-- Way back: Docs/ops/server-changes-2026-12-24.md.

begin;

alter table public.community_settings alter column report_auto_hide_duration set default interval '90 days';
update public.community_settings set report_auto_hide_duration = interval '90 days'
where report_auto_hide_duration = interval '7 days';
update public.community_hides set expires_at = hidden_at + interval '90 days'
where source = 'auto' and lifted_at is null and expires_at < hidden_at + interval '90 days';

commit;
