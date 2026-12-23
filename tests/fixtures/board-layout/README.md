# Board layout fixtures

Shared by the board firmware (`firmware/test/host/board_recipe_host_tests.cpp`, run by `firmware/test/host/run.sh`) and the app. Both must give the expected answer for every case. The layout rules are in `Docs/plans/board-recipes-design.md`, "Contract (v1)", and `firmware/src/board_layout.h`.

Every file is `{ "cases": [ { "name", "input": {...}, "expected": {...} } ] }`. Dates are `YYYY-MM-DD`. `recipe` is `"simple"` or `"weekly_goal"`. `anchor` is the era start, `today` the board's logical today.

## cells.json

Where one day is drawn.

- input: `recipe`, `anchor`, `today`, `day`
- expected: `drawn` (bool); when true, `row` (0..7, top is 0) and `col` (0..20, left is 0, newest)

When `drawn` is true and the day is at or before `today` (and, in Simple, at or after `anchor`), the cell maps back to the same day (the firmware checks `dayForCell` too).

Simple: n = day − anchor, column = floor((today − anchor) / 8) − floor(n / 8), row = n mod 8, drawn when n >= 0 and 0 <= column <= 20.
Weekly goal: column = weeks between the Monday of `day` and the Monday of `today`, row = weekday (Monday 0), drawn when 0 <= column <= 20. Days before the anchor are drawn too, as older firmware drew them; only the goal judging (the status row) respects the era. Row 7 is the week status row.

## week-status.json

One week's status pixel in Weekly goal.

- input: `done_mask`, `in_era_mask` (bit r = weekday r, Monday is bit 0; a day is in the era when it is on or after the anchor), `target` (0..7, 0 = no goal that week), `current_week` (bool)
- expected: `status`: 1 success, 0 fail, −1 dark

Rules, in order: no day in the era, or target 0: dark. Only done days in the era count. Current week: success when the count reaches the target, else dark. A week that starts before the era is dark unless its first done day is no later than weekday 7 − target. Otherwise success when the count reaches the target, else fail.

## pictures.json

The whole 8x21 board, as a friend's board is drawn from its recipe and day log.

- input: `recipe`, `anchor`, `today`, `day_log` (`{"end","n","bits"}`, the contract shape; `end` is `today`), and for Weekly goal `week_targets` (21 entries, column 0 first, 0 = no goal)
- expected: `rows`: 8 strings of 21 characters, row 0 first. `.` off, `#` a done day, `S` week success, `F` week fail

Weekly goal draws every done day in its 21 columns; the status uses the week-status rules with the anchor as the era start. Simple has no status row.
