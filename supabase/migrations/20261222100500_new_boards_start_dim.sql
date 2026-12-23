-- New boards start dim, with automatic brightness off, like firmware 2.0.0
-- (kDefaultBrightnessPercent = 25; self-built boards have no light sensor).
--
-- A device row exists from the claim until the board's first snapshot with
-- only these defaults. In that time the app shows them, and restoring that
-- row's board onto another one sends them. An ordinary settings change sends
-- only what the owner changed.
--
-- Only the defaults change. Existing rows keep their values, and a board's
-- own report still sets both.

begin;

alter table public.devices
  alter column ambient_auto set default false,
  alter column brightness set default 25;

commit;
