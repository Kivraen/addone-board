-- Optional emails are off until a person turns them on. The row is made without
-- values by every app version (1.1.0 to 2.1.0), by
-- mark_first_habit_created_for_email_lifecycle and by the email-preferences page,
-- so the column defaults decide. Rows that exist stay as they are.
-- Way back: Docs/ops/server-changes-2026-12-24.md.

begin;

alter table public.email_preferences
  alter column all_non_service_email_enabled set default false,
  alter column board_progress_enabled set default false,
  alter column habit_coaching_enabled set default false,
  alter column product_news_enabled set default false;

commit;
