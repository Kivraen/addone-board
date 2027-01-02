# AddOne, for coding agents

**Does the person only want to understand AddOne, or build one?** Read https://justadd.one/agents/index.md first. It is written for agents that guide someone, and you need no code for it.

AddOne is a habit tracker people build themselves: an ESP32 board with 8 x 21 lights and one button. It joins the owner's account during setup and works with the AddOne app on iPhone and in a browser (app.justadd.one). One account can have up to five boards, each with its own habit. At the end of setup the page asks whether to share the board with everyone on AddOne or keep it private; until the person answers, it stays hidden (`readShowing` in `web/setup/src/page-rules.ts`). An account without a board can have one habit in the app; it moves onto the first board with its days (`supabase/migrations/20261226120000_app_habit.sql`, `lib/app-habit.ts`; in the code it is a device with `in_app`). It also works alone, with no account and no server. This repository holds everything: firmware, setup page, 3D model, build guide, app and server. It was made with a lot of help from AI and is shared as it is, partly untested. The maker may not answer, so solve things from what is here, and check against `README.md` and `firmware/TESTED.md` what has really been tried.

## This repository is public

Everything you commit here can be read and copied by anyone, at once and for good. Deleting it later does not take it back.

- **Never commit** keys, passwords, tokens, private keys, certificates' key files, `.env` files, database backups or dumps, server logs, real user data, email addresses, board IDs, MAC addresses, Wi-Fi names or people's names. The same goes for commit messages, issues, pull requests, screenshots and release files.
- **Share what builders need, not more.** Comments, commit messages and release texts explain the code. They don't describe how the live server is run, who uses AddOne, or a security problem that is still open: [report that privately](SECURITY.md).
- **Where secrets live:** in the ignored `.env` files on the person's own computer, and in the hosting service's own secret settings. The `*.example` files show only the names. In tests, use made-up values.
- **Two values look like keys and are meant to be public:** the server address and the publishable ("anon") key in `firmware/include/cloud_config.public.h` and `web/setup/setup-config.production.json`. Every app and board carries them, and the database rules protect the data. A `service_role` or `sb_secret` key is never public.
- **Before every commit**, read `git diff --staged` and run `gitleaks git --staged` if you have [gitleaks](https://github.com/gitleaks/gitleaks). GitHub runs the same scan on every push and pull request. Never switch it off, and never add an exception for a real value.
- **If something slipped in:** stop and tell the person. Replace the key at the service that issued it first, because it counts as stolen from the moment it was pushed. Only then remove it from the files. If you find someone else's secret here, report it as [SECURITY.md](SECURITY.md) says, not in an issue.

## Before you change anything

Ask the person what they want to do, and whether they have a board in front of them. Most requests fit one row:

| They want to | Work in | Read first |
| --- | --- | --- |
| Look around before they build | nothing, show them | https://kivraen.github.io/addone-board/try/, the setup with a pretend board |
| Make a first small change | see the steps | `CONTRIBUTING.md`, "Your first change" |
| Know if it is safe, or what a board sends | nothing, check it for them | `SECURITY.md`, "What a board sends, and where" |
| Build a board | nothing, guide them | `hardware/README.md` |
| Fix a board that doesn't work | nothing, guide them | `hardware/FIX.md`: by what the person sees, each cause with a safe check and how we know it |
| Correct or add a cause in that list | `hardware/help/faults.mjs`, then `node hardware/help/write.mjs` | the comment at the top of the file |
| Change the lights, button or counting | `firmware/` | `firmware/DEVELOPING.md` |
| Use another ESP32, panel or pins | `firmware/include/config.h`, then `hardware/` | `firmware/DEVELOPING.md`, `hardware/CHANGE-THE-MODEL.md` |
| Change the case | `hardware/cad/`, `hardware/print/` | `hardware/CHANGE-THE-MODEL.md` |
| Change the setup page | `web/setup/`, `lib/setup/` | `web/setup/README.md` |
| Change the page the board shows on the home Wi-Fi | `firmware/src/home_*`, `web/board/` | `Docs/AddOne_Device_AP_Provisioning_Contract.md`, "On the home network" |
| Set up a board they built and use the app | nothing, guide them | `hardware/README.md`, sections 4 and 5 |
| Change the app, or run their own server | `app/`, `supabase/` | `Docs/SELF_HOSTING.md` |

`Docs/AddOne_V1_Canonical_Spec.md` says how AddOne behaves. It wins for behaviour. For what this release has and needs, `README.md` and `hardware/README.md` win: older documents describe a light sensor and a hotspot-only setup in the iPhone app, and a board you build needs neither. Read the contract in `Docs/` before you change how the board, setup page, app or server talk to each other.

## What is true today

"What works and what doesn't" in `README.md` is the list. Do not tell a person that something works on a real board when that list, `firmware/TESTED.md`, or "What nobody has tested yet" in `hardware/README.md` says nobody has. If they try it, offer to update the list.

## The core: keep it if the board should work with the app

People may change anything here. The build in the guide is one example, not the easiest, cheapest or best way, and other parts and methods are fine. Check the power wiring again when they differ. One small part is different: the 8 x 21 grid, what counts as on and off, and the code that exchanges messages with the app and server. A board that keeps this part as it is works with the app and with friends, and can follow later updates of it.

`Docs/CORE.md` lists the files and the rules. Run `node tools/firmware-core/check.mjs` when you are done with a firmware change: it names every core file, function or value that changed. Before you edit one of them:

1. Tell the person that this change means their board may stop working with the app, and ask if that is fine.
2. Look for a way to do it outside the core first. New screens, animations, sensors and pages almost never need it.
3. If they say yes, go ahead. It is their board, and it keeps working on its own.

## Commands

Node 22 (22.13 or newer) or Node 24 (24.3 or newer). The firmware also needs [PlatformIO](https://platformio.org/install/cli), a C++ compiler and Python 3.

```sh
npm ci
npm test                            # app, setup page, server helpers; about a minute
npm run typecheck
firmware/test/host/run.sh           # firmware logic, no board needed
firmware/test/host/run_pairing.sh   # Wi-Fi setup and pairing, needs the OpenSSL headers
node tools/firmware-core/check.mjs  # is the core untouched?
(cd firmware && pio run -e addone-esp32dev-public)   # the firmware people install
ADDONE_SETUP_CONFIG=none node web/setup/build.mjs && node web/setup/serve.mjs
                                    # then http://localhost:5174/?fake=board, a pretend board
npm run web                         # the app with sample data
node tools/build-widget-content.mjs # after a change to what the iPhone widgets show: the server has a copy of that code
tools/run-security-sql-tests.sh     # database rules, needs Docker
```

A pass looks like this: the Node tests end with `# fail 0`, the type check prints no error, `run.sh` ends with `after check-in: ok`, the core check says `unchanged`, and PlatformIO says `SUCCESS`. If something fails before you changed anything, say so before you go on.

`firmware/README.md` shows how to put your own build on a board. `firmware/test/sim/README.md` runs the real firmware on a simulated ESP32.

## When a person prints the light grid

Print it in PETG, both the black part and the white squares, because it sits closest to the LEDs. The Bambu project is set to PLA, so they have to change both filaments first. Never mix PETG and PLA in it.

## When a person already printed a light grid

Files downloaded up to 25 December 2026 may have closed the 34 small channels along the long edges of the light grid with a thin wall. Ask them to look before the LED panel goes in. "Which light grid?" in `hardware/README.md` says what to do.

## Safety, when a person has hardware in front of them

You cannot see the wiring. Go one step at a time, ask what the multimeter shows, and stop when the answer is not the expected one. `hardware/README.md` has the full steps; these rules matter most:

- **Never USB and the 5 V supply at the same time.** Before USB goes in, the supply comes out of the wall. A board you are still building keeps the panel's three plugs (5V, GND and GPIO 5) off the expansion board until its first power-on. A finished board keeps all its plugs on. Don't run a finished board from a computer's USB port at full brightness. If a finished board keeps restarting on USB, or the computer warns about USB power, unplug USB first, then take those three plugs off.
- **The supply feeds the LED panel, and the panel's second 5V/GND pair feeds the ESP32.** With the supply, the current for the lights never goes through the ESP32 or its expansion board. On USB it does, which is why a finished board must not run at full brightness there.
- **5 V on a 3.3V pin destroys the ESP32.** Both sit in the same row on the expansion board. Check with the power off that the pin beeps with VIN and not with 3V3.
- **Joints A and B, on the supply's side, stay in lever connectors**: people measure there before the first power. Crimp connectors are only for C, D and E, in the size of the wire (red is usually for 22 to 18 AWG, blue is for thicker wire). They do not open again, so check which wire is which first, and pull each joint: no wire may move.
- **The clock runs on 3V3**, never 5V: many clock boards would charge a battery that must not be charged.
- **The setup page can test the button and clock** of a new board right after the install, over USB. The lights are dark then, which is normal: they are tested last, on the 5 V supply. The test can be skipped. If a part fails, unplug USB before anyone touches a wire.
- **From firmware 2.2.3 on, a board without a marked day plays a 6-second start animation** each time it gets power. That is normal. Ask whether all 168 lights shone white together, and whether the logo at the end looked right. The small update file does not have it.
- **The dark front is glued to the light grid, not to the case**, and only after everything works. Up to 26 December 2026 the guide said the case. Such a board opens only after that glue is cut, so ask where the glue is before you tell someone to take the four back screws out.
- **A 5 V supply of 3 A**, or a bigger one with a 3 A fuse. 9 V and 12 V supplies can have the same plug.
- **Do not raise the power limit or the brightness** in `firmware/include/config.h` without working out the supply, the wires and the heat again. All lights at full power need about 10 A.
- [The build video](https://youtu.be/kxAKPPrTUHc) (about 10 minutes) shows one real build. The guide wins where they differ: lever connectors instead of the video's crimp connectors, 6 mm tray screws, clear silicone, and the multimeter checks. The video doesn't show those, and they must be done before the first power.
- Nobody has measured the heat of a full board in a closed case. Keep the guide's warning about not leaving it alone. It holds until the board has been full once, after about 21 weeks, and has stayed cool.

## Sending a change back

Only if the person wants to. Read `CONTRIBUTING.md` and fill in the pull request template honestly, above all what was not tried. Say that an agent wrote it. One small change per pull request: the maintainer has little time, and may not answer. Do not open issues or pull requests by yourself, and do not post in the person's name without asking them.

## Rules for changes

- **Ask the person before you install on, or erase, a board that is plugged in.** Do not erase a board in use, and do not flash one merged image over it. That deletes its days. Offer to save the flash first: `firmware/README.md`, "Save a copy first", has the commands for saving and for putting it back. That file holds the Wi-Fi password and the board's key: never commit it.
- Warn people not to hold the button while they plug the board in: from 10 seconds on, that clears the habit and all days.
- Give your own firmware a higher version number that carries `-mine`, such as `2.4.2-mine.1`. Boards refuse older files over their own Wi-Fi, and `-mine` keeps our updates over the internet from replacing it. Without it, a board in an account can install our next version by itself, over the person's changes. Put it on a board with `pio run -e addone-esp32dev-public -t upload`, which keeps the days. `firmware/README.md` also says how to go back to the original. A board in an account takes firmware only over USB or from our server.
- Pure logic lives in files that also compile on a computer (`*_core`, `board_recipe`, `time_zone`). Put new logic there and add a test in `firmware/test/host/`. A new test file also needs its lines in `run.sh`, which names each one.
- Measure time with `millis() - since >= wait` or `firmware/src/uptime.h`, never `millis() < until`: the counter starts again at 0 after 49.7 days, and boards run for years. `run.sh` fails on the second form.
- Show a press, a setting or an answer only after it is stored. Every write to the board's storage can fail or be cut off by a pulled plug; `firmware/test/host/storage_host_tests.cpp` cuts each one.
- Some examples are shared between firmware, app and database, for example in `tests/fixtures/`. Change all sides together.
- The firmware talks to the project's live server, which real people use. Do not send it test traffic or made-up boards. Test with the pretend board, the simulator or your own server.
- Database changes go in a new file in `supabase/migrations/`. Do not edit an existing one.
- A follower can't read a friend's board rows. When something on its card changes, the database tells the followers' open apps over Supabase Realtime, and the app reads the card again (`supabase/migrations/20270111100000_tell_open_apps.sql`, `hooks/use-people-live.ts`). A new thing on the card also goes into `snapshot_on_card` there, in a new migration.
- How fast one of the five cheers comes back is the server's to say: `get_cheers` tells it (`back_every`, in seconds), and the app says it with each cheer (`p_back_every`). An app that doesn't say it is counted at one a minute, as older apps count by themselves. With a server of your own, apply the migrations before you use the newer app (`supabase/migrations/20270118100000_cheers_back_slower.sql`, `lib/cheer-volley.ts`).
- A cheer is only for a check-in of today: a completed week without one can't be cheered. The server decides it (`supabase/migrations/20270122100000_cheer_only_today.sql`, then deploy `send-notifications` again), the app shows the same (`cheerOf` in `lib/community/today.ts`). With that migration, an older app still shows the button for a completed week, and says that it can't be cheered now.
- From version 2.3.0 the iPhone app can send notifications. They are off until a person allows them. With your own server you need your own Apple push key: `Docs/SELF_HOSTING.md`, section 5, says what else.
- From version 2.9.0 friends who follow each other can nudge each other in the iPhone app, with a short message on a day that isn't done yet. Today's light on the friend's board blinks until its button is pressed: that press only stops the blinking, the next one marks the day. The board needs firmware 2.3.0 or later. On your own server it is off until `notification_settings.nudges` is true.
- From version 2.13.0 people put those they follow in their own order, one on Home and another on People, and take them off Home (hold a row, then the minus; "Show on Home" on the person's page brings them back) without unfollowing. Everybody starts on Home. This is kept on the device for each account (`store/friend-order.ts`), and so is the choice of large or small boards on People, for the whole device (`store/people-view.ts`). The server knows nothing of it.
- Code is MIT. Everything in `hardware/` is CC BY-NC-SA 4.0: free to build and change, not to sell.
- The project's own server passwords, backups and working notes are kept in a separate private place. If a task seems to need them, ask the maintainer. Do not recreate them here.
- Some comments name design notes that are not in this repository. The documents in `Docs/` describe the result.

## Good first things to try

Each one is small enough for an evening. The tests cover the logic, but not how something looks on the lights.

1. **Your own colours.** The colours are in `paletteForPreset_` and the lines around it in `firmware/src/board_renderer.cpp`, in `PALETTES` in `firmware/src/home_page_html.h` for the board's own page, and in `constants/palettes.ts` for the app. Change all three. For one board in an account you need no code: the app's board settings can change each colour.
2. **A small show for a full week.** After a check-in every board plays an animation, a bigger one when the week's goal is met. This is on from the start, with a different one each day, in an order nobody can guess. `firmware/src/checkin_animation.*` draws them, and `after_checkin.h` decides which one plays. Change one of the goal animations and you see it at the check-in that meets the goal. A new one goes at the end of the list, because the app knows them by number, and the app needs the same drawing in `lib/board-art/checkin-animation.ts`: a test compares the two. The older `reward_…` settings do nothing here.
3. **A name on the setup page**, so a family with two boards can tell them apart.
4. **Another ESP32 or other pins.** Start with the pins in `firmware/include/config.h`. Another grid size is possible too, but it changes the core.
5. **The board's page on the home Wi-Fi.** Try it on phones and routers we don't have, and write down what happened in `firmware/TESTED.md`.
6. **A deeper case, another button, another socket.** `hardware/CHANGE-THE-MODEL.md` says which numbers to change and what to check afterwards. Use `hardware/cad/addone.step` as the safe starting point: the Fusion file was edited before publishing, and nobody has opened it since. The wire clips in `hardware/print/` have a firmer foot than the ones in the model.
7. **Your own server and app.** `Docs/SELF_HOSTING.md` has never been followed from start to finish. Do it, and fix the guide on the way.
