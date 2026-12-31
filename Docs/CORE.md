# The core: what stays, so your board works with the app

**Core version 1**, December 2026, firmware 2.0.0 and later.

Change your AddOne as much as you like. One small part should stay as it is: the part that keeps the days and talks to the AddOne server. If it stays, your board can join an account, work with the app and be seen by friends, with all your own ideas in it.

**Joining is optional.** A board works without an account too. If you never want to join, you can change everything, this part too.

## What must stay true

1. **One habit, one yes or no per day.** A day is done or not done. Not a number, not a half.
2. **The grid is 21 columns of 8 lights.** Goal mode: 21 weeks of 7 days, plus one light per week that shows whether the goal was met. Simple mode: one light per day, 8 days per column. An extra screen, more lights around it or a sound is fine; the grid still means the same days.
3. **The board decides.** It keeps its own days and its own time. The server only mirrors what the board confirms.
4. **The day changes at the owner's reset time in the owner's time zone**, midnight unless they chose another.
5. **The board is who it says it is.** It makes one root secret, keeps it through a reset, and never prints or sends it. The identity key made from it goes to the server once, over TLS, when the board joins.
6. **It speaks the messages below, unchanged.**

## The messages

Exact formats: [the contract between board and server](AddOne_Device_Cloud_Contract.md) and "Contract (v1)" in [the design of the two modes](plans/board-recipes-design.md).

| The board sends | What is in it |
| --- | --- |
| Joining an account | its ID, its firmware version, and a proof made with its key |
| Its state, after every change | a number that goes up with each change, the Monday of this week, which weekday today is, 21 x 7 days as true or false, 21 week goals (0 to 7, 0 = none), the last 168 days as `day_log`, and its settings |
| A sign of life | its version and free storage |
| An answer to each command | `applied`, `failed` or `cancelled` |
| "Today is done", for friends | the same days and colours, so a friend's board can show them |

| The board receives | What it does |
| --- | --- |
| `set_day_state`, `apply_history_draft` | changes one day, or several past days |
| `apply_device_settings`, `apply_board_recipe` | changes settings, or the mode and its start date |
| `reset_history`, `restore_board_backup`, `factory_reset` | starts over, or puts saved days back |
| `play_friend_celebration` | shows a friend's board for a moment |
| `apply_board_art` | optional, only for a board that reports `art_caps`: what it shows after a check-in |
| `request_runtime_snapshot`, `enter_wifi_recovery`, `begin_firmware_update` | sends its state, opens its setup Wi-Fi, looks for an update |

The same command can arrive twice, and must then count once. A command the board can't do gets the answer `failed`; it is never ignored.

**Settings.** The board reports only names and values the contract knows. Keep your own extra settings on the board, under your own storage name, and don't send them. A colour set of your own: report `palette_preset` as one of `classic`, `amber`, `ice`, `rose`, and send your colours in `palette_custom` (`dayOn`, `weekSuccess`, `weekFail`).

**Version.** Name a changed firmware `2.4.1-mine.1` (`ADDONE_FIRMWARE_VERSION` in `platformio.ini`): a board with `-mine` in its version never takes our updates over the internet, and the setup page leaves it as it is unless you choose to replace it. Never go below 2.0.0; `2.0.0-mine.1` counts as below.

## Which files that is

`node tools/firmware-core/check.mjs --list` prints them. All are in `firmware/src/` unless a path is given.

| Part | Files |
| --- | --- |
| Who the board is | `identity_core`, `identity_proof`, `device_identity`, `nvs_evidence`, `claim_answer`, `firmware_version` |
| Joining a Wi-Fi network and an account | `provisioning_*`, `pairing_core`, `pairing_crypto_mbedtls`, `pairing_http`, `pairing_wiring`, `pairing_boot_flags`, `serial_setup`, `firmware/include/provisioning_contract.h` |
| Messages | `cloud_client`, `cloud_poll`, `cloud_timing`, `realtime_client`, `firmware/include/cloud_config.h`, `firmware/include/tls_roots.h` |
| Days, modes and the grid | `habit_core`, `habit_store`, `habit_tracker`, `day_log`, `board_recipe`, `board_layout` |
| The local day | `time_zone`, `time_zone_table`, `time_service`, `clock_keeper` |
| Where storage sits | `firmware/partitions/addone_ota_v2.csv` |

Three files are mixed:

- **`firmware_app.cpp`** is the main program. Most of it is yours. The functions that build and send the messages, carry out commands, and join or reset are core; they are named in `tools/firmware-core/core.json`.
- **`firmware/include/config.h`**: pins, brightness and times are yours. `kHardwareProfile`, `kPanelRows`, `kPanelCols`, `kDaysPerWeek` and `kWeeks` stay.
- **`device_settings`** is yours to add to, except `DeviceSettingsSyncPayload::read`, which reads a settings message. Keep the settings it has, with their names and values.

## What is free

Everything else: what the lights show and how (`board_renderer`, `board_transition`, `checkin_animation`, `board_art`), colours, brightness, the button's extra gestures, sounds, sensors, more screens, the board's own Wi-Fi page, pins, the case, and features nobody has thought of. Put a new feature in its own file and call it from `firmware_app.cpp` in one place. That keeps later updates easy.

One caution: the network code runs beside the lights. A feature that makes the loop wait, or uses up the memory, breaks the core without touching it.

## Check your version

From the top of the repository, no board and no install needed for the first line:

```sh
node tools/firmware-core/check.mjs      # is the core untouched?
firmware/test/host/run.sh               # do days, modes, time and identity still behave?
firmware/test/host/run_pairing.sh       # does pairing? needs the OpenSSL headers
```

The first one names every core file, function and value that differs. It compares text, so it can't see new code outside the core that works around it, for example by changing the days before they are sent. The other two run the core against the same examples the server and the app use. Passing them means your board still speaks the contract as far as we can check without a server. It is not a promise that joining will work.

If you use Claude Code, Codex or a similar tool, tell it: *"Read Docs/CORE.md. Don't change the core. Run the core check when you are done."*

## Taking in a newer core

The core will change as the project grows. Its version goes up when the messages change. To bring a newer one into your own version, with your changes committed first:

```sh
git remote add addone https://github.com/kivraen/addone-board.git    # once
git fetch addone
git merge addone/main
```

If you left the core alone, git can only find conflicts in your own parts, mostly in `firmware_app.cpp`. Keep the new version of the core functions and put your calls back around them. If your copy has no shared history with ours, for example a downloaded zip, copy the files that `--list` prints from the new version, then the core functions named in `core.json`.

Then run the three checks, build, and install over USB. Your days stay.

## Known gaps

- **Official updates.** Without `-mine` in its version, a joined board can install our next update by itself, and that replaces your changed firmware.

## For maintainers

After a deliberate change to the core, run `node tools/firmware-core/check.mjs --write`. If the board and the server now say something different, raise `core_version` in `core.json` and here, and describe the change in the contract.
