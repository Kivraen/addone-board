begin;

-- R1 (rebuild plan): drop three function versions nothing calls.
--
-- Checked on 2026-12-12 against app/, hooks/, lib/, providers/, components/,
-- store/, firmware/src, services/, tools/, supabase/functions and every
-- function body in the database:
--   * set_shared_board_celebration_preferences: the app always sends the six
--     named arguments, which only the newer version accepts.
--   * update_active_habit_metadata_from_app: the app always sends
--     p_settings_patch, which only the newer version accepts.
--   * set_day_state_from_app: the app calls request_day_state_from_app; the
--     only mention left is the generated types file.
-- While both versions of the first two existed, a call that left out the
-- newer arguments was ambiguous to PostgREST. After the drop it resolves to
-- the remaining version, whose extra arguments have defaults.

drop function if exists public.set_shared_board_celebration_preferences(uuid, uuid, boolean, text);
drop function if exists public.update_active_habit_metadata_from_app(uuid, text, text, integer);
drop function if exists public.set_day_state_from_app(uuid, date, boolean, uuid, timestamp with time zone);

commit;
