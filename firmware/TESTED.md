# What was tested, and what was not

Versions 2.0.0 to 2.1.3, December 2026. The release is 2.1.3. Older results stand here with their own version number. An honest list, so you know where to be careful.

## Passed on a real board

One of the original boards (ESP32, 21 columns of lights, clock chip, button), on 2026-12-22. The final code:

- The setup page in Chrome: erase, install, a habit saved, the home Wi-Fi joined.
- The QR code from the last screen opened the board's page on a phone, and the page opened on a laptop, over the home Wi-Fi.
- About ten seconds without power: it came back with the habit and the right time.
- A new firmware file sent over the board's own Wi-Fi: installed in about 25 seconds, with the habit and the marked day still there. Files that are broken, cut short or for other hardware were refused, and an upload cut off halfway did not block the next.
- Starting over by holding the button for 12 seconds, then saving a new habit over its Wi-Fi.
- A firmware that crashes at the start went back to the version before it by itself in about a second, with habit and day. (Put on the board over USB as a new update.)

Builds of 2.0.0 made earlier that day, before home Wi-Fi was added:

- The board's own Wi-Fi page from a phone: opening it with a 5-second hold, saving a change, closing by itself after 5 minutes.
- The dark front: the lights are easy to see in a bright room and comfortable in the dark, at the low brightness it starts with.
- The habit and the marked days are still there after restarts and after installing a newer and an older version over USB.
- 30 presses in an hour of running, none missed; the clock was right to a few seconds after that hour.
- The day changes at midnight and keeps the last one, a half-hour time zone works, and a wrong date is refused or asked about without losing days. A clock that is days behind asks for the time and keeps the days.
- Starting over by holding the button from plugging in.

With an account, on 2026-12-22. A test build with the same account code, on a test server:

- Set up from the app in Chrome: the board registered by itself and joined the account.
- Four changes from the app reached the board in 0 to 4 seconds. The first change after a longer quiet time was not timed, nor was a button press on its way to the app.

With an account on the live server, on 2026-12-23. One board, on one evening:

- The release (`1bfa46d`), installed and set up in the browser: the board joined the account by itself.
- A press on the button showed in the app within a second, and a change in the app reached the board in about 0.7 seconds.

Over the air, on 2026-12-23. The small build of 2.0.0 (`addone-esp32dev-public-small`, SHA-256 `33054fc5...`) went through the real server to three original boards in accounts, two on 1.0.0 and one on 1.0.1:

- All three run 2.0.0. From the tap in the app to the new version took about 1 to 2.5 minutes, and the board confirmed it about a minute later. The marked days are the same as before.
- On the first board the name, goal, colours and brightness were compared too, and stayed. After more than a minute without power it came back on 2.0.0. Two changes from the app were applied in 0.5 and 0.6 seconds. A button press reached the server. Two were asked for and one arrived; it is not known whether the button was pressed twice.

Older firmware ran on a few boards for about a year. Version 2.0.0 is largely new since then.

## Passed only on a simulated board

The real firmware in QEMU, with pretend Wi-Fi, lights and button:

- Home Wi-Fi: a wrong network, the code on the lights, a day changed from the page, losing the Wi-Fi and coming back, forgetting it.
- The board's own page opening by itself when a phone joins its Wi-Fi.

## Simulated boards with the merged app (2026-12-23)

Old firmware 1.0.0 and 1.0.1 and release 2.0.0 (`1bfa46d`) ran in a simulated ESP32 against a practice server with the new database. No real board was used.

- 1.0.0 and 1.0.1: joining, habit, colours, brightness, presses, taps, past days, offline and back, moving to another Wi-Fi, removing and joining again: worked. One press about 40 seconds after a start did not arrive in time, once on each.
- 2.0.0: from an empty board to connected in the browser app, daily use, past days, restart, offline and back: worked.
- Update over USB from 1.0.0 and 1.0.1 to 2.0.0 with "keep": account, Wi-Fi, 38 days and settings stayed.
- Factory reset and setup in the same account: the days came back only after asking again, because the button was pressed before they arrived. Not run without that press.
- Following: two old boards flashed for each other in about 6 seconds. In a mixed group of three, some flashes arrived and some timed out; those were not run again.
- Update over the air to the small 2.0.0 (`addone-esp32dev-public-small`) from 1.0.0 and 1.0.1: account, Wi-Fi, days, goal and colours stayed. A file that crashes at the start: the board went back to 1.0.0 by itself. Power cut before the update was confirmed: 1.0.1 came back with its days, and with a press made just before. The simulator had to be switched off and on after the install, so the restart itself needs a real board.

## 2.1.0 to 2.1.2 on real boards (2026-12-23)

One test board, in an account, on the real server:

- 2.1.0 over USB: 16 marked days stayed, Wi-Fi came back after 9 and 14 seconds, the start pattern ran as designed, and all 12 new friend animations played. They were filmed; the camera can't judge exact colours.
- **Fault in 2.0.0 and 2.1.0:** while a board has its live connection open, it often has no memory for a second secure connection. It then accepts "Install update" but never fetches the file. Way through: tap Install once, wait a few seconds, unplug the board, plug it in. 2.0.0 took 2.1.0 this way.
- 2.1.1 fixes that: the board closes the live connection for the call and opens it again. The small 2.1.1 (commit `6f3b50c5`, SHA-256 `a6b85d58...`) then went over the internet to the board, with the live connection open and no restart by hand: 60 seconds from the tap to the new version, all server calls answered, days unchanged. The board ran a test build with the same fix, numbered 2.0.9, before it.
- Not tried by hand on a real board: a press in the first 45 seconds after an update, a press during a friend's flash, and a power cut on 2.1.1. Both presses passed on a simulated board: each counted once, and no other day changed.
- 2.1.1 also went over the internet to one original board in daily use: all marked days and the settings stayed.
- 2.1.2 is 2.1.1 with the logo of 2.0.0 at the start instead of a light pattern. The small build (`e2db8e14`, SHA-256 `b125bf01...`) went over the internet to the test board in 60 seconds, days unchanged, and it was still on 2.1.2 after a restart.
- Don't use "Set up Wi-Fi" in the app in the first 45 seconds after an update: the board then goes back to the old version.

- **Full 2.1.2 after a setup from empty: the board restarted every 16 seconds.** The secure connection to the server is about 5 seconds of computing without a pause, and the framework restarts the board after 5 seconds of that. Earlier calls that day took 4.2 to 4.8 seconds in all, so every version so far is close to the limit. A board caught in this can't fetch an update, because the update check is what stops it: it needs USB. Read from the crash record on the board. 2.1.3 waits 30 seconds. Don't install 2.1.2.

## 2.1.3 on a real board (2026-12-23)

One test board, the full build that the setup page installs, code `77ce1037`:

- Set up from empty in the browser: it joined the account, its days came back, and it then ran for 15 minutes without a restart.
- The release file is the same code, built by GitHub (`firmware.bin`, SHA-256 `4ff8c270...`). It was installed over USB on the same board with Wi-Fi, account and days kept, ran for 15 minutes without a restart, and came back online after a reset. With this exact file, a setup from empty and a button press were not repeated.
- A second original board was erased, got the same code over USB (`64152442...`), and was then set up as a new board from the iPhone app (test version of 2.0.1), over its own Wi-Fi and without a cable, on 2026-12-24. It joined the home Wi-Fi and an account. Six changes from the app were applied in about a second each. One day was marked on the board itself, most likely with the button.
- Not tried with this version: running for days, an update from it to a later one, and a board built from the guide.

## 2.1.0 to 2.1.2, simulated boards (2026-12-23)

- Update over the air from 1.0.0 to the small 2.1.2: days, brightness, colours, goal, time zone, Wi-Fi and account stayed, and it was confirmed and still on 2.1.2 after a restart. The live connection was not part of this run: the practice broker had no login for this board, so it asked the server by itself instead.
- Update over the air to the small 2.1.0 from 1.0.1 and from the small 2.0.0: days, goal, colours, brightness and time zone stayed. The simulator had to be switched off and on after one of the two installs, as before.
- Presses, taps, past days, offline and back, a tap during a restart: worked.
- All 12 new friend animations were sent through the test server and played at normal speed without a crash. How they look was not checked here. A board on 2.0.0 got the closest old animation instead of a new name.
- The faster Wi-Fi tries were tested with the host tests only; the simulator has no real Wi-Fi.

## Never tested on a real board

- Power going away for more than a few seconds, and in the middle of an update. How long the clock chip keeps the time depends on its battery.
- Running for days or weeks. The final version ran only for a short test.
- A board built from the build guide, start to finish. A board without the light sensor.
- Edge, Firefox and Android phones.
- With a board built from the guide: the iPhone app, friends, and changing its Wi-Fi from the iPhone app. Friends and the app's messages passed on a simulated board.
- Power lost during an update over the internet, before the board has confirmed the new version. One try came too late: the board had confirmed already. On a simulated board the old version came back.
- A change made in the app while the board is off: it was not seen arriving on a real board, because the next change replaced it after 14 seconds.

## Known limits

- After a firmware file is uploaded, holding the button does not cancel it. Without a press the board drops it after 3 minutes.
- Opening the board by its name (`http://addone-xxxx.local`) can take about 5 seconds on a Mac. The address with numbers, which the QR code uses, opens at once.
- A clock that jumps more than 30 days ahead is believed after 10 minutes, and old days can scroll away. If the board shows a wrong date, save on its Wi-Fi page within those 10 minutes.
- After more than 30 days without power, a press in the first 10 minutes is lost if the power goes again in that time.
- An update that starts but then hangs is not kept, but the board does not restart by itself: unplug it, plug it in, and the old version is back. This was read from the code, not tried.

## If something goes wrong

Install the release again over USB: that works even when the firmware on the board does not start. "Install" on the setup page keeps your days, "erase" starts fresh. If you tested something on this list, tell us in Discussions, whether it worked or not, and this page gets shorter.
