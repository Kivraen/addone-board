-- Board modes (recipes), cloud part 1 of 5: the new command kind.
--
-- A mode change needs its own command kind: old firmware fails an unknown
-- kind cleanly, but silently drops unknown keys inside apply_device_settings.
-- An enum value cannot be used in the transaction that adds it, so this file
-- holds nothing else.
--
-- Payload (Docs/plans/board-recipes-design.md, "Contract (v1)"):
--   {"recipe":{...},"anchor_date":"YYYY-MM-DD","weekly_target":3,
--    "effective_week_start":"YYYY-MM-DD","base_revision":41}

alter type public.device_command_kind add value if not exists 'apply_board_recipe';
