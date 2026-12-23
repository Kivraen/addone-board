# Board recipe fixtures

Shared by the board firmware (`firmware/test/host/board_recipe_host_tests.cpp`, run by `firmware/test/host/run.sh`) and the app. The rules are in `Docs/plans/board-recipes-design.md`, "Contract (v1)".

Every file is `{ "cases": [ { "name", "input": {...}, "expected": {...} } ] }`.

## recipes.json

Which recipe JSON a board accepts.

- input: `json`, the exact text the board is given (it may be empty or not JSON at all)
- expected: `valid` (bool); when true, `id` (`"simple"` or `"weekly_goal"`)

A recipe is valid only when it is a JSON object of at most 256 bytes with exactly the keys `v`, `id`, `step`, `mark`, `layout` (`rows`, `block`, `align`) and `goal` (null or `{"per"}`), no duplicate keys, no other keys, integers without a fraction or leading zero, strings without escapes, nothing after the object, and the values of one of the two recipes:

- Simple: `{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}`
- Weekly goal: `{"v":1,"id":"weekly_goal","step":"day","mark":"toggle","layout":{"rows":7,"block":7,"align":"monday"},"goal":{"per":"week"}}`

Key order and whitespace do not matter.

## day-log.json

The `day_log` encoding: `{"end":"YYYY-MM-DD","n":168,"bits":"<hex>"}`. Bit i (byte i div 8, mask 1 << (i mod 8)) is day `end − i`. Each byte is two lowercase hex characters, first byte first, so `bits` is 2 × ceil(n / 8) characters (42 for n = 168).

- Encode cases. input: `end`, `n`, `done_days` (dates); expected: `valid: true`, `bits`
- Decode cases that must be refused. input: `end`, `n`, `bits`; expected: `valid: false`. Refused: uppercase or non-hex characters, the wrong length, a set bit at or beyond n, an invalid `end`, n outside 1..256
