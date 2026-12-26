# What was tested, and what was not

Versions 2.0.0 to 2.2.1, December 2026. The release is 2.2.1. Older results stand here with their own version number. An honest list, so you know where to be careful.

## Passed on a real board

One of the original boards (ESP32, 21 columns of lights, clock chip, button), on 2026-12-22. The final code of 2.0.0:

- The setup page in Chrome: erase, install, a habit saved, the home Wi-Fi joined.
- The QR code from the last screen opened the board's page on a phone, and the page opened on a laptop, over the home Wi-Fi.
- About ten seconds without power: it came back with the habit and the right time.
- A new firmware file sent over the board's own Wi-Fi: installed in about 25 seconds, with the habit and the marked day still there. Files that are broken, cut short or for other hardware were refused, and an upload cut off halfway did not block the next.
- Starting over by holding the button for 12 seconds, then saving a new habit over its Wi-Fi (a board without an account).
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

Over the air, on 2026-12-23. The small build of 2.0.0 (`addone-esp32dev-public-small`, SHA-256 `33054fc5...`) went through the real server to original boards in accounts, on 1.0.0 and 1.0.1:

- All of them took it. From the tap in the app to the new version took about 1 to 2.5 minutes, and the board confirmed it about a minute later. The marked days are the same as before.
- On one board the name, goal, colours and brightness were compared too, and stayed. After more than a minute without power it came back on 2.0.0. Two changes from the app were applied in 0.5 and 0.6 seconds. A button press reached the server. Two were asked for and one arrived; it is not known whether the button was pressed twice.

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
- 2.1.1 also went over the internet to an original board: all marked days and the settings stayed.
- 2.1.2 is 2.1.1 with the logo of 2.0.0 at the start instead of a light pattern. The small build (`e2db8e14`, SHA-256 `b125bf01...`) went over the internet to the test board in 60 seconds, days unchanged, and it was still on 2.1.2 after a restart.
- Don't use "Set up Wi-Fi" in the app in the first 45 seconds after an update: the board then goes back to the old version.

- **Full 2.1.2 after a setup from empty: the board restarted every 16 seconds.** The secure connection to the server is about 5 seconds of computing without a pause, and the framework restarts the board after 5 seconds of that. Earlier calls that day took 4.2 to 4.8 seconds in all, so every version so far is close to the limit. A board caught in this can't fetch an update, because the update check is what stops it: it needs USB. Read from the crash record on the board. 2.1.3 waits 30 seconds. Don't install 2.1.2.
- Full 2.1.3 (`77ce1037`, SHA-256 `64152442...`) written over USB onto that same looping board, Wi-Fi and account kept: the first secure calls took 5.7 to 6.5 seconds, no restart, the restored days came back, and changes from the app arrived.
- Wi-Fi search on an empty board with 2.1.3: 5 of 5 answered on the first try, after 9.1 to 9.3 seconds. The search that hung on the page once was not reproduced.
- **Setup from empty with the full 2.1.3** on the setup page: Wi-Fi, account, moving a habit from the old entry and bringing its days back all worked. All 336 stored days and the settings were the same afterwards, and it ran 15 minutes without a restart or a dropped connection.
- Update over Wi-Fi from the small 2.1.2 to the small 2.1.3 (SHA-256 `4e275907...`): 72 seconds to the restart, confirmed 50 seconds after the new start, every call answered, days unchanged. Secure calls take 4.5 to 4.7 seconds on the small build and 5.7 to 6.5 on the full one, against the same server in the same hour; why the full one is slower is not known.
- The full 2.1.3 as GitHub builds it for the public release (SHA-256 `4ff8c270...`), over USB with account and days kept: 15 minutes and one reset without a restart of its own or a failed call.
- Original boards also went over Wi-Fi to the small 2.1.3, from 2.1.2 and from 2.1.1: first try, one restart each, days and settings the same.
- Three presses while the board was not yet online were kept and reached the app afterwards.

## Cancelling a Wi-Fi reset (2.2.1), simulated board (2026-12-24)

- Opened with the 5-second hold and from the app, then one short press: back on the saved Wi-Fi without a restart, no check-in, and a command from the app arrived 8 seconds later. Letting go of the hold did not cancel it.
- Unplugged during the reset: setup opened again, and a press cancelled it. Unplugged after a cancel: it started normally.
- Left alone without a phone: closed by itself after ten minutes, and took a command afterwards.
- Not tried on a real board. A press during the pairing code and the 30 minutes with a phone joined: host tests only.

## 2.2.1 `7c8fee02`, simulated boards (2026-12-24)

Same code as the release, with throwaway signature keys and the simulator's server. All files were signed.

- Over the air to the small file from 1.0.0, 2.1.3 and 2.2.0, to the full file from 2.1.3 and 2.2.0, and from the small 2.2.1 to a signed 2.2.2: days, settings and owner kept, still the new version after a restart, and a press reached the server.
- Power cut before the board had confirmed: it went back to 1.0.0 with its days. The server had already said "succeeded".
- A file without a signature, with one byte changed, or signed with another key: refused (`signature_invalid`) and its start wiped. The board stayed on 2.2.1 with its days. A file signed with the spare key was accepted.
- A readable Wi-Fi password sent over the board's hotspot: refused, and pairing was still offered.
- Setup from empty with the full build and the setup page's own messages over USB, once with a password and once on a network without one: the board joined the Wi-Fi and the account, took the habit, sent a press to the server, and after a power cut it was back with the same owner and days. The simulator has no real radio: the search for networks and the joining itself were not tested.
- An open copy of the saved network: not joined, the board stayed offline and counted presses. When the protected network came back, it reconnected and the days arrived.
- A signed version that crashes at the start: it started, crashed, and the board went back to 2.2.1 by itself with its days. The simulator hung at the restart into it, so its boot record was set back to "new" and the board started cold.
- While restarting into an update, the simulator sometimes crashed in its own network task or in the light driver, which it replaces only in part (1.0.0 and 2.2.1). Both are repaired in `test/sim`. Not seen on a real board.

## 2.2.1 on real boards (since 2026-12-24)

- The small file (signed, SHA-256 `af82b054...`) over the internet to a self-built board in an account: confirmed, and ten minutes later still on 2.2.1 with the same days and settings.
- The full file for USB (built by GitHub, not signed, SHA-256 `ddbeaa08...`). It is the file under Releases. Over USB on the same board without erasing, together with the large slot layout: it started as 2.2.1 and connected, and after about six minutes and one restart all 169 days, the settings, the account and the chosen art were the same.
- The signed full file (SHA-256 `bd722230...`), which boards get over the internet, is the same source with a slightly older Arduino core. It ran on the simulated board only.
- A setup from empty (large slots): the board joined its account and sent its first reports. Nobody noted what the lights showed.
- Not tried on a real board: a button press and longer running with the full file, an update with the signed full file, and cancelling a Wi-Fi reset with a press.

## 2.1.3 on a real board (2026-12-23)

One test board, the full build that the setup page installs, code `77ce1037`:

- Set up from empty in the browser: it joined the account, its days came back, and it then ran for 15 minutes without a restart.
- The release file is the same code, built by GitHub (`firmware.bin`, SHA-256 `4ff8c270...`). It was installed over USB on the same board with Wi-Fi, account and days kept, ran for 15 minutes without a restart, and came back online after a reset. With this exact file, a setup from empty and a button press were not repeated.
- Another original board was erased, got the same code over USB (`64152442...`), and was then set up as a new board from the iPhone app (test version of 2.0.1), over its own Wi-Fi and without a cable, on 2026-12-24. It joined the home Wi-Fi and an account. Six changes from the app were applied in about a second each. One day was marked on the board itself, most likely with the button.
- Not tried with this version: running for days, an update from it to a later one, and a board built from the guide.

## 2.2.0, simulated boards (2026-12-24)

Code `5750f7b8`, built for the simulator, against a local copy of the server. Not the released files themselves, and no real board.

- Update over the air from 1.0.0 to the small 2.2.0, and from 2.1.3 to 2.2.0, small on the small slots and full on the large ones: confirmed, days, settings and account stayed, still 2.2.0 after a restart, and a press reached the server.
- A board on 2.2.0 with art chosen and the day done, put back to 2.1.3 over USB with the settings left alone, and updated again: days, settings, account and the chosen art stayed.
- Power off before the board had confirmed 2.2.0: the old version came back with all days, and the update was offered again.
- The full file offered to a board on the small slots: refused (`partition_layout_mismatch`), nothing installed.
- A later version that crashes at the start: the board went back to 2.2.0 by itself, days kept, and told the server.
- The simulator had to be switched off and on after each install, as before.

## 2.1.0 to 2.1.3, simulated boards (2026-12-23)

- Update over the air from 1.0.0 to the small 2.1.3: days, settings and account stayed, it was confirmed, and after a restart it was still on 2.1.3 and took a press. In a first run the power went off before the board had confirmed the new version: 1.0.0 came back with its days. In two runs 1.0.0 crashed in its light driver while restarting; the simulator can't start again after a crash, so these say nothing about a real board.
- Update over the air from 1.0.0 to the small 2.1.2: days, brightness, colours, goal, time zone, Wi-Fi and account stayed, and it was confirmed and still on 2.1.2 after a restart. The live connection was not part of this run: the practice broker had no login for this board, so it asked the server by itself instead.
- Update over the air to the small 2.1.0 from 1.0.1 and from the small 2.0.0: days, goal, colours, brightness and time zone stayed. The simulator had to be switched off and on after one of the two installs, as before.
- Presses, taps, past days, offline and back, a tap during a restart: worked.
- All 12 new friend animations were sent through the test server and played at normal speed without a crash. How they look was not checked here. A board on 2.0.0 got the closest old animation instead of a new name.
- The faster Wi-Fi tries were tested with the host tests only; the simulator has no real Wi-Fi.

## 2.2.0 helps itself, simulated board (2026-12-24)

One simulated board with an account and a practice server, with shorter times (3 minutes for 15, 40 seconds for the stuck loop, 4 minutes for a day). It took the update over the practice server, then after its restart:

- Kept: all well, no Wi-Fi, server gone, server answers 503, server silent, a missing right, a login page.
- The old version came back: key refused, no secure connection although the server is there, main loop hung.
- No server for a "day": one restart, none in the next one.

## 2.2.0 on a real board (2026-12-24)

A self-built board in an account, on USB, with the small file and the old slot layout:

- Update over the air from the small 2.1.3: about a minute, confirmed, still on 2.2.0 after a restart. Days, settings, account and the chosen art stayed.
- The same with the large file and the large slot layout, from the full 2.1.3: 70 seconds to the restart, confirmed, still on 2.2.0 after another restart, all 169 days there.
- Back to 2.1.3 over USB with the saved settings of 2.2.0, and up again: the same.
- A check-in with its celebration, the pause and the art after it, a try-out on top that gives way to the art again, taking the day back: worked, without a restart. About 95 KB of memory stayed free, the largest piece 39 to 47 KB.
- The button: a press ends the art and today stays done, the next press opens today again, one more checks in again. A 5-second hold while the art is on opens Wi-Fi setup, with the days untouched.
- Seven hours in a row without a restart. A short Wi-Fi fault made four calls to the server fail; half a minute later all worked again.
- No Wi-Fi for five and a half minutes: a check-in in that time played its celebration and art, and reached the server five seconds after the Wi-Fi was back, over HTTPS with the art still on. Friends got no flash for it, on purpose: it was too old by then.
- A button held while a friend's flash over the art ends: simulated board only. The day stays when it was done, and the press checks in when it was open.

## Never tested on a real board

- The self-help of 2.2.0 above: a new version going back because the server refuses it, the restart of a stuck board, and the one restart in the night. The list to try: Part E of `tools/bench-setup/CHECKLIST.md`.
- A board in an account, started over with the 12-second hold and then used without the account; adding it from a second account, which should be refused; and the full erase by button, which should give a new ID.
- Power going away for more than a few seconds, and in the middle of an update. How long the clock chip keeps the time depends on its battery.
- Running for days or weeks. The final version ran only for a short test.
- A board built from the build guide, start to finish. A board without the light sensor.
- Edge, Firefox and Android phones.
- With a board built from the guide: the iPhone app, friends, and changing its Wi-Fi from the iPhone app. Friends and the app's messages passed on a simulated board.
- Power lost during an update over the internet, before the board has confirmed the new version. One try came too late: the board had confirmed already. On a simulated board the old version came back.
- A change made in the app while the board is off: it was not seen arriving on a real board, because the next change replaced it after 14 seconds.
- With 2.2.0: a new day while the art is on.
- The Wi-Fi rule of 2.2.1 with a real radio: a network saved with a password is not joined when it is open. The simulator only copies the rule. To try: a second access point with the same name and no password; a board saved with a password for an open network (it should stay off that network and say so in the USB log).
- The signature check of 2.2.1 refusing a file from the server (see the simulated boards above).

## Known limits

- After a network fault a board can take hours to come back online by itself. Unplug it for a moment and plug it in again. The days are on the board and stay. Read in the code of 2.2.1, not seen on a board.
- Up to 2.2.0, Wi-Fi setup opened with a 5-second hold stays open on a board in an account, also after unplugging (five blue dots). To close it, go through "Wi-Fi and recovery" in the app with the same Wi-Fi. From 2.2.1, one press closes it.
- From 2.2.1, WEP routers don't work, and a board saved with a password for a network that has none goes offline after the update. Way out: hold the button 5 seconds and enter the Wi-Fi again without a password.
- After a firmware file is uploaded, holding the button does not cancel it. Without a press the board drops it after 3 minutes.
- Opening the board by its name (`http://addone-xxxx.local`) can take about 5 seconds on a Mac. The address with numbers, which the QR code uses, opens at once.
- A clock that jumps more than 30 days ahead is believed after 10 minutes, and old days can scroll away. If the board shows a wrong date, save on its Wi-Fi page within those 10 minutes.
- After more than 30 days without power, a press in the first 10 minutes is lost if the power goes again in that time.
- An update that starts but then hangs is not kept. Up to 2.1.3 the board does not restart by itself: unplug it, plug it in, and the old version is back. From 2.2.0 it restarts after 15 minutes.
- An update that can't talk to the server goes back after 15 minutes (from 2.2.0).

## If something goes wrong

Install the release again over USB: that works even when the firmware on the board does not start. "Install" on the setup page keeps your days, "erase" starts fresh. If you tested something on this list, tell us in Discussions, whether it worked or not, and this page gets shorter.
