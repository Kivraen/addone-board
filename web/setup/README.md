# Setup page

The page that installs the firmware over USB and sets a board up. Names such as "design 7.2", "S3" or "B1" below come from the maintainers' own design notes, which are not public; this file says what matters from them.

- Build: `node web/setup/build.mjs` (writes `web/setup/dist/`)
- Serve locally: `node web/setup/serve.mjs`, then open `http://127.0.0.1:5174/?fake=board`
- Practice board: `?fake=board&scenario=<name>`; the names are in `src/fake-board.ts` (it reports the firmware's own state names, `SetupRecovery` or `Tracking`). It loads only on localhost, 127.0.0.1 or [::1], and on the practice copy. With it comes a practice cloud (`src/fake-cloud.ts`): the sign-in code is shown on the page, nothing leaves the browser.
- Practice copy: `node web/setup/build.mjs --practice` (writes `web/setup/dist-practice/`) makes a page of its own that only shows the pretend board, on any address. It is online at https://kivraen.github.io/addone-board/try/, for people who want to look before they build.

## Setup without an account

The second choice on a page with sign-in ("Set up without an account"), the only path on a page without: connect, check, install, one form (habit name, mode, time zone, time the day starts; a new board starts with "Main habit" and Goal, 3 days a week: `DEFAULT_SETUP_HABIT` in `lib/setup/habit.ts`), the home Wi-Fi or "Use it without Wi-Fi", done. The habit is saved before the Wi-Fi is asked, so nothing on that step can end setup: a failure returns to the list with the reason, a pulled cable goes to the last screen. On a home Wi-Fi the last screen shows a QR code (`src/qr.ts`) with the board's address and a key, and both addresses. `lib/setup/local.ts` holds the rules; the board side is in the AP contract, "Setup without an account". "Use an account instead" leads to the sign-in path.

The release page: `ADDONE_SETUP_CONFIG=web/setup/setup-config.production.json ADDONE_SETUP_ALLOW_PRODUCTION=1 node web/setup/build.mjs`. Its public values and the firmware's `cloud_config.public.h` must name the same project; `tests/firmware-web-release.test.mjs` checks it.

`ADDONE_SETUP_CONFIG=none node web/setup/build.mjs` builds the page with no sign-in at all, for firmware without a server. It talks to no other host. Such a page never updates a board that may belong to an account, because that would cut the board off: it offers to leave it or to erase it (`may_have_account` in `lib/setup/firmware-plan.ts`).

Practice: `scenario=no_account`, `no_account_again`, `no_account_no_clock`, `no_account_storage_failed`, `no_account_wrong_password` (the home Wi-Fi refuses the first try).

## Look and the board

The page looks like the app: system font, the app's colours, grouped lists, white buttons. On a desktop the board and the step list (each step with a short status of what the board or the person confirmed) share one panel and are equally wide; the current step is alone on the right. The list must not be narrower than the board, and the list is better than steps across the page. Below 820px the board is on top, then the steps as thin bars; their words stay for screen readers. Rules: `boardPicture`, `stepStatus`, `stepPosition` in `src/page-rules.ts`; words in `src/copy.ts`. The board is the photo `assets/board/board-front.webp` with 168 lights drawn over it (`src/board-view.ts`, light positions from `lib/board-photo.ts`).

The drawing lights only what the real board lights in that step: movement here and none there looks like a board that doesn't respond. Never invented days. `boardPicture` marks each picture as the board's (`by: "board"`) or the page's own (`by: "page"`), and the caption never says the board shows something the page only assumes.

| Step | Picture |
|---|---|
| Start, choosing the port | All off. The page's own. |
| Checking | All off: the board is held in its bootloader. |
| Installing | All off, as the board shows nothing of the install. The bar shows the progress. |
| Restarting | The start-up mark, once, then off, in the timing of `playStartupAnimation`. |
| Sign-in and Wi-Fi, new board | Blue middle light and four corner lights (`board_renderer.cpp`, `renderRecoveryState`). |
| Joining | Blue middle light, pulsing. The page's own: it cannot see the board. |
| Joined | The middle light. Green from firmware 2.1.0 on; before, still blue, and green only after `claim_retry`. |
| Clock not set (`TimeInvalid`) | Orange exclamation mark and the Wi-Fi sign. |
| Habit | What the board shows then: no days yet, or its own days. |
| Done, or a board of this account | The board's real days, read from the account every 3 s for 15 min (`src/live-board.ts`), so a press on the button shows up. |

## Installing on a real board

`src/flasher-tool.ts` installs firmware with esptool-js 0.7.1, vendored in `vendor/esptool-js/` (see `VENDORED.md` there). `src/flasher-browser.ts` loads it from the page's own host the first time a board is read.

What it does, and what the tests check without a board:

- Classic reset into the bootloader; refuses anything but a classic ESP32 with an identified flash of at least 4 MB and the flasher stub running.
- 460800 baud. When esptool-js drops back to 115200 itself, or a read or write fails, the rest of the page stays at 115200.
- Reads come back exact (length and the board's MD5 checked) or fail; each packet waits at most 5 s, and a pulled cable ends the call at once.
- Writes only the release's four parts, compressed, each checked by MD5. Never a merged image, never a byte in 0x9000-0xE000. Erases everything only when the person chose to.
- Only releases for dio / 40m / 4MB are accepted, and the bootloader's header must already say so: esptool-js 0.7.1 would rewrite it without fixing its SHA-256.
- The start page draws the browser's port window and says which line to click (`src/port-window.ts`). The window lists only the USB chips these boards use (WCH, Silicon Labs, FTDI, Prolific, Espressif); when nothing was chosen, "Show every port" lists all. "Start over" asks for the port again, so a wrong pick can be put right.
- Resets the board into its app and closes the port afterwards, on every path, so the page can ask `setup_info` again.
- Leaving the page while it writes asks first.
- Module paths carry a content hash (`dist/app-<hash>/`); the bundle sits at `dist/vendor/esptool-js-<version>/`. The build stops if `bundle.js` differs from its recorded sha256.

Listed for a check on real boards (firmware/TESTED.md says what has been done since):

- B1: what opening the port does to the board, in Chrome, Edge and Firefox, on a CP2102 and a CH340 board.
- B2: probe and fresh install on an erased chip, including the switch to 460800 and the reset into the app.
- B9: update without erase keeps ID, history, Wi-Fi and owner.
- B10: install with erase gives a new ID.
- B11: power cut while writing, then writing again, recovers.
- B12: after a USB update the board reports the new version and takes the next OTA.

## Sign-in and Wi-Fi

- Cloud settings: `setup-config.json` holds the Supabase URL and the public anon key only (dev project by default). `ADDONE_SETUP_CONFIG=<file>` picks another file. `config.mjs` refuses anything but an https origin with an anon key for the same project, and refuses the production project unless `ADDONE_SETUP_ALLOW_PRODUCTION=1`.
- The build adds that origin, and only it, to `connect-src` in the meta tag and writes `dist/config.json`; `serve.mjs` sends the same CSP header.
- `src/supabase-lite.ts` talks to Supabase with `fetch` (email code, refresh, sign out, `rpc`, table reads, the person's own first and last name). Sign-in tokens live in `sessionStorage` for this tab only; the Wi-Fi password and the claim token stay in memory and go only to the board.
- The page creates and binds the setup session, sends `setup_provision` over USB, then follows the session until the board claims it.
- Habit step (new boards only; a Wi-Fi change ends at the claim): it suggests a **Goal** of 3 days a week called **Main habit**. One screen: the name (pre-filled "Main habit", the app's normaliser and length limit), the mode as a radio group (Simple, or Goal, selected first), and for Goal the days a week (1-7, 3 to start); rules in `lib/setup/habit.ts`, words in `src/copy.ts` (`HABIT_MODES`, `HABIT_STEP`). "Finish setup" saves it; "Skip for now" finishes with the defaults. The page then calls, as the app's onboarding does, `update_active_habit_metadata_from_app` (`p_device_id` read from the claimed session, `p_habit_name`, `p_daily_minimum: null`, `p_weekly_target` null for Simple or 1-7 for Goal, `p_settings_patch: { recipe_id, timezone }` with `recipe_id` `simple` or `weekly_goal`, since 1-7 alone keeps the current mode) and `complete_device_onboarding_session` (`p_session_id`). Between them, best effort as the app, `mark_first_habit_created_for_email_lifecycle` with the save's receipt (`device_id`, `habit_started_on_local`, `history_era`); its failure is ignored. Until the last call works the app hides the board. A failure keeps what was picked and offers Try again; once the first call worked, a retry with the same habit sends only the last. The done screen shows the mode from the answer's `recipe_id` when present. If the cloud refuses Simple ("This board needs a firmware update before it can use Simple.", or the pre-modes "Weekly target must be between 1 and 7.") the page says so, switches the form to Goal (3 days, Simple greyed out) and puts focus on the days; Skip then finishes with Goal, 3 days. A refusal trying again cannot change (the board is no longer this account's, or the session is gone) says so plainly, with "Continue without it" instead of Try again. Leaving the page during this step asks first.
- Time zone: the browser's zone, resolved as the app resolves the phone's (`resolvePhoneTimezoneForDevice` in `lib/device-timezone.ts`: a zone the firmware knows as it is, another real zone as its current fixed offset such as `UTC+01:00`, anything else `UTC`). The same value goes into the new session (`p_bootstrap_timezone`) and into the habit save's settings patch. The patch always carries it: the board learns its zone only from the `apply_device_settings` that save queues, and its first snapshot may already have written its default (Pacific) into the device row. The app sends it only when its field differs from the row, which the same race can defeat; sending it always queues one command the board would get anyway.
- A board started over (reset, then set up again in the same account): the cloud marks it `recovering` and holds its saved days. After the claim the page reads that (`devices.recovery_state`), calls `restore_current_board_to_device_from_app`, finishes the setup and skips the habit step. If the restore is refused the setup still finishes and the app puts the days back. Practice: `scenario=started_over`.
- Waiting for the board: a real board tries the Wi-Fi for 20 minutes, so the page waits 20.5. The server ends a setup after 15 minutes, so the page says 15. It says how long it has waited, and after the first failed try offers "Try again or change network". That button, "Try again" on the failure screen and a new sign-in first ask the account whether any setup sent to this board was claimed (`findClaimed`); if so the page goes on to the habit. A claim that arrives after the page gave up does the same. Practice: `scenario=late_join`.
- Who sees the board: a new person's first board is shown to everyone under their first and last name (`profiles.display_name`; `get_my_board_choice`, `set_my_boards_shown`). The habit step asks for both names when there is no usable name yet, filled in from the person's own profile row; both empty keeps the board hidden. Otherwise it says the name others see. Nothing is made visible before the habit step has shown the name. Saving happens on the last screen; a refused name is said there and can be changed. Practice: `scenario=name_refused`.
- Coming back: after sign-in (and on the first screen when the tab is already signed in) the page reads the account's claimed sessions (`device_onboarding_sessions?status=eq.claimed`, owner-only RLS) with the app's rule (`claimedSessionShouldHideDevice`, newest claimed session per board) and offers to name the habit of a board that still needs it, if the person still owns that board (`devices?id=in.(...)`, owner-only RLS, approved owners: a board given away or removed since is skipped). With a board plugged in, only that board's own unfinished setup counts, and only when the board is on its Wi-Fi already: its habit step opens straight away, also when the page is opened again, and "Not now" closes the link and goes back to the first screen, which offers the habit again. Another board's unfinished setup never interrupts: it waits on the first screen (and in the app). The step list leaves out "Sign in" for a person who came signed in, and shows only the habit when no board is plugged in. A check answered after a sign-out or a second sign-in is dropped.
- Erasing a board of your own: when signed in, the page asks the account right after the check whether this board is in it (`ownsBoard`, by the ID the board gave, or `AO_` plus the chip's address when it gave none). Before an erase it then asks "This is already your board. Keep its days?", with keeping first; it also asks when the answer could not be had. An empty board, another account's board and a person not signed in get no question.
- "Done, keep my Wi-Fi": a board that is set up already (updated just now or not) can stop at the sign-in step or the Wi-Fi step. The board is left as it is, and a session made for a Wi-Fi change is cancelled.
- New boards switched off (`registration_closed`): said only after the Wi-Fi step, when the server refuses the claim, because nothing the page may read tells it earlier. The words name no day; the daily limit (`registration_limit`) says tomorrow. Practice: `scenario=registration_closed`.
- Start page: one line on the 5 V supply and the panel's two plugs, always in view, because most boards arrive already wired. The done screens end with the steps after USB (`WIRED_AFTER`). The copy the web app serves has "Back to the app" on top (practice: add `&app` to the address).
- No Web Serial (Safari, Firefox before 151, iPhone): the page says USB is not available, and still offers sign-in, so a board whose habit was never named can be finished from there. Nothing else works without USB.
- Done screen: the habit, then where to use the board: `IPHONE_APP_URL` and `WEB_APP_URL` in `src/copy.ts` (an empty string hides the button).
- Try again after a failed or cut-off write reads the board again and writes with the same choice, without asking again; it asks only when the board now needs another choice (a choice that kept the data and a changed plan). Rule: `rewriteWithSameChoice` in `lib/setup/machine.ts`.
- Practice: `scenario=name_save_fails` (the save fails once), `scenario=finalize_fails` (finishing fails once after the save), `scenario=unfinished` (a board of this account whose habit was never named), `scenario=another_unfinished` (another board of this account still waits for its habit: it must not interrupt this one), `scenario=no_longer_owned` (an old unfinished board given away is not offered; this board leaves the account before its habit: the final refusal), `scenario=save_sign_in_expires` (the sign-in lapses at the save: sign in again, the setup is found and finished), `scenario=unsupported` (no Web Serial: sign in to finish a board), `scenario=no_simple` (the board reports firmware without modes at its claim: Simple is refused, Goal and Skip finish). The practice board reports its mode with its claim (Simple for a fresh board, Weekly goal for one set up before); the practice cloud keeps it, names a new board's habit "Day one", keeps the mode for 1-7 without `recipe_id` as the SQL does, and queues a `recipe` command when the save changes the mode.
- Wi-Fi step: the board scans (`setup_scan`, about 7 s) and the page lists what it found, one row per name, strongest first, with signal bars and a lock for secured networks, and under it a line that the board sees only 2.4 GHz. "Scan again" waits out the board's 10 s cooldown; "Other network…" opens the name field (hidden networks). If the board cannot scan (firmware before S5 answers `not_available`, or it is busy), the page shows the name field with no error. Network names are inserted as text only. Practice: `?fake=board&scenario=ready` shows the list, `scenario=no_networks` an empty scan, `scenario=old_firmware` the name field. Rules: `networkRows` and `rescanWaitMs` in `src/page-rules.ts`.

Left for later:

- No "restore previous board" offer: the app offers to bring back a board's earlier history after a reset; the page always starts a new one.
- Two tabs of the page (a duplicated tab copies `sessionStorage`) share one refresh token; the first to renew it signs the other out.
- New-style `sb_publishable_` keys: `config.mjs` accepts only the JWT anon key for now.

A setup with an account ran on real boards on 23 and 24 December 2026: `firmware/TESTED.md`.

## Hosting

Live at https://app.justadd.one/setup/ (with accounts, built into the web app by `web/app/build.mjs`) and https://justadd.one/setup/ (without). https://kivraen.github.io/addone-board/setup/ is a copy without accounts that GitHub builds from the newest release (`.github/workflows/pages.yml` in the public repository).

To host your own: publish `dist/` with a `firmware/` folder next to it, as `make-web-release.mjs` makes it (`firmware/latest.json` comes from `make-web-release.mjs point-latest`). It needs `https`, because browsers allow USB only there.
