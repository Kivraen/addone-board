# What was tested, and what was not

Versions 2.0.0 to 2.4.2, December 2026 and January 2027. The newest release is 2.4.2, the code here. It runs on real boards in daily use since 1 January 2027, which kept their days. 2.2.2, 2.4.0 and 2.4.1 were never released to everyone. Older results stand here with their own version number. An honest list, so you know where to be careful.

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

## Supabase's new publishable key, simulated boards (2026-12-26)

The code of 2.2.1, built as "2.2.2" with a new public key (`sb_publishable_...`), against a practice server that refuses the old keys. This is not a release.

- Large and small file: updated over the internet from 2.2.1 with the old key, days kept. After the old keys were switched off, a press and a change from the app still arrived, also after a restart. Large file only: set up from empty.
- With a key the server refuses: after 16 minutes the board went back to 2.2.1 with its days. The simulator hung at that restart and was power-cycled.
- Not tried: a real board, and Supabase's own server.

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

## Years of life in fast time (after 2.2.1), on a computer and simulated boards (2026-12-26)

These changes come with version 2.2.2. Everything in this list ran on a computer or a simulated board; what a real board has shown stands in the next part.

- Days: 260 made-up boards for 8 years each, with restarts, time servers that are wrong or silent, a clock chip that fails now and then, year ends, leap days and clock changes. 771,489 days and 484,892 presses came out as a second program, written separately, says they must.
- Time zones: every zone the board knows against the public zone tables, every half hour from 2026 to 2037. Different only in Cuba (one hour, until 14 March 2027) and Gaza and Hebron (three weeks around October 2036 and 2037).
- Power cut at every single write, about 97,000 times on a computer and 48,000 times with the ESP32's own storage code on a simulated board: no day lost, and every press the lights had shown was still there.
- Storage that refuses a write: the press is tried again for about an hour; an answer says "stored" only when it is. Starting a board over tries up to five times to clear the old days.
- Wear: at three changes a day the storage uses less than one hundredth of its rated life in ten years.
- The whole firmware on a simulated board against a server and a network that fail: answers that stop halfway, drip or never come, errors, a wrong certificate, no names, a live connection that dies, a Wi-Fi that carries nothing, no internet for minutes, a wrong time server, tasks that stand still, and the plug pulled 25 times around a press. Counting went on through all of it, and afterwards the server had the right state. How to repeat it: `test/sim/README.md`. Waiting times were shortened for this.
- The final code on simulated boards: the update from 2.2.1 with the large and the small file, and with the large file back to 2.2.1 and forward again over USB. Every day and setting stayed, presses and changes from the app arrived. With the normal waiting times, a board on a Wi-Fi that carries nothing joined again after about 20 minutes. An earlier build with a wrong key went back to 2.2.1 after about 18 minutes; the simulated board hung at that restart and needed the plug pulled once.

## Automatic updates on simulated boards (2026-12-27)

A practice server with the rules for automatic updates, signed files, and nobody tapping Install:

- A 2.2.1 board (large slots) whose owner had turned automatic updates off was only offered 2.2.2. Turned on, it installed 2.2.2 by itself after its next start.
- The plug pulled while the new version was still on trial: 2.2.1 came back with its day and did not fetch the file again that day. A day later (the practice server's clock entry was moved back) it installed 2.2.2 again and kept it. The day was the same and a press reached the server.
- Another 2.2.1 board kept running and nobody restarted it: it asked by itself, installed 2.2.2 and kept it. It asked after 2.5 minutes instead of an hour, shortened for this test.
- A version that crashes at its start, given to a 2.2.2 board: the old version came back, and the file was not fetched again that day. The next day it is tried again, three times in all.
- The simulated board hangs at a restart, so it was switched off and on there. The boards had no day or one day marked. Not tried: a real board, and the small file.

## 2.2.2 on a real board, before its release (2026-12-27)

One test board with a clock chip and the large slots. Test builds of the 2.2.2 code with the new server key, installed over USB without erasing. The first one also had another light show for new boards, which is not in 2.2.2; the presses right after a start ran without any.

- Update from 2.2.1: it started as 2.2.2, was back on the home Wi-Fi in about 7 seconds, and the live server answered every call. No crash.
- 12 minutes without any power, USB and 5 V supply both out: it showed the days one second after the start, before it had Wi-Fi, so the clock chip had kept the time.
- A button press marked the right day and reached the server, and the celebration and the art played.
- Starting over by holding the button for 12 seconds, on a board that belongs to an account. Then a new habit saved from a phone over the board's own Wi-Fi, without a home Wi-Fi. A marked day was still there after pulling the plug.
- Six times: plug pulled, plugged in, one short press as soon as the start logo was gone. Every press counted, about two seconds after the start, and every change was still there after the next pull.
- Five times: one press, then the plug pulled, four of the times 0.2 to 0.6 seconds after the press was counted. Every press was still there after the next start.
- Not explained: in a round of quick starts, the board's log has no press for two of them, with the plug pulled about 2.4 seconds after the start. Whether the button was pressed then can't be told from the log. Repeated with five starts and a press 2.0 to 2.7 seconds after each: all five counted.
- The start animation of a new board, watched on its lights in a build that plays it at every start: it looked right. That it ends with a press and stays away once a day is marked ran on a simulated board only; a restart by software and the trial of an update are checked by the host test only.
- Not tried on a real board: everything that 2.2.2 repairs when Wi-Fi, internet or server fail, hours or days without power, an update over the internet to 2.2.2, and the small file.

## 2.4.2 (since 2027-01-01)

The same as 2.4.1, except that the board changes light by light between its pictures instead of all at once: to art and back, from a cheer or a celebration back to the days, and when a color or a day changes from the app. A press of the button is still answered at once.

On simulated boards, with their lights read many times a second:

- **Updates:** the small file from 1.0.0, 2.3.0 and 2.4.1, the full one from 2.3.0, 2.4.0 and 2.4.1. Each board installed it and kept every day, also after a restart.
- **Presses during a change:** they never took back a day that was done. A press that interrupts a picture only ends it. A press right after a nudge arrives counts as the check-in, a later one stops the nudge first.
- **A day marked in the app** shows its light within a tenth of a second.
- **Color changes**, one and five in a row: the lights reach the last color about a second later and never go dark in between.
- **A power cut in the middle of a change:** the same days afterwards.

On real boards in daily use, since 1 January 2027:

- **Updates over the internet,** the small file from 2.3.0 and 2.4.1, the full one from 2.4.0: each board took it by itself in about two minutes, with one restart, and kept every day and setting. A board with the small file also came through its first midnight.
- **One download broke off** on the way. Nothing was installed, and the board went on with its old version and all its days.

Not tried on a real board: an empty board set up over USB with this version, and the file built by GitHub. The soft changes themselves were seen in a film made from the board's own code and measured on simulated boards; how they look on a real board isn't written down here yet.

## 2.4.1 (2026-12-31)

The same as 2.4.0, except for how colors are rounded on a dim board. At the lowest brightness a light has two or three steps, and on 2.4.0 one orange nudge was seen to blink red, yellow and red on a real board.

By calculation, with the board's own code:

- **Colors:** every color of a coarse grid at every brightness the board has, all palettes, nudges, celebrations, a friend's flash and the start show. In 2.4.0 up to one lit light in ten had a clearly wrong color in celebrations at the lowest setting, now none does. No light that was on goes off, and the brightest pictures ask for no more current.
- Not better: a very dark color you chose yourself can still be off at the lowest setting, and lime and yellow look the same there.

On simulated boards:

- **Updates** from 2.3.0 and 2.4.0 with both files, and from 1.0.0 with the small one: each board installed it and kept every day.

On real boards: it ran from 31 December 2026 on, and the days were kept. An orange nudge at the lowest brightness blinked in one clean orange.

## 2.4.0 (since 2026-12-30)

On two test boards, with builds of it over USB:

- **Celebrations:** all six new ones played on a real board and were watched on its lights. About 66 pictures a second, the longest gap 21 ms, and the free memory was the same after 21 of them as before.
- The marked days stayed, and there was no crash.

Over the internet, with the signed files:

- Boards in daily use installed the small file and the full one once we had started the update, without anybody touching the board, in under three minutes each, and kept all their days, colors and celebrations.
- The first midnight on the full file: the new day began on time, no day was lost, no restart.
- Two test boards on the same desk lost their live connection for up to two minutes several times, one of them still on 2.3.0; each time they came back by themselves. Boards elsewhere did not. The cause is not known.

On simulated boards:

- **Update from 2.3.0:** the small file installed by itself and kept every day, also when the server was silent for the first 6 minutes. With the server gone for 30 minutes the board went back to 2.3.0 by itself, with a press made in between, and took the update again a day later.
- **Network faults:** slow, broken and missing answers, a wrong certificate, no names, no internet, a Wi-Fi that carries nothing, a wrong time, tasks that stand still, and 25 power cuts right after a press: no day was lost.
- Not tried on a real board yet: joining the Wi-Fi again after 5 minutes when calls fail, a check-in on Automatic that lands on each of the new celebrations, and weeks on this version.

## 2.3.0 on real boards (since 2026-12-28)

Two test boards got builds of it over USB. A press during and after a cheer was tried on the released code itself.

- **Nudge:** today's light pulsed for 59 minutes. The first press stopped it and left the day open, the next one recorded the day. No restart, and the free memory stayed level.
- **Cheers:** a show lasts 2.7 seconds, and the board goes straight back to its days. With today done, a press during the show and one 0.8 seconds after it changed nothing; one 1.7 seconds after it took today back, and the next press recorded it again.
- **Over the internet:** boards took the signed small file and the signed full one by themselves. Each was confirmed in about two minutes, at the first try, with all its days. The test board made new connections to the server after the update and after one more restart.
- **Wi-Fi:** the test boards lost much of their Wi-Fi traffic in spells, on 2.2.3 and on 2.3.0 alike. One of them reached nothing for about 15 minutes on each version, though it counted as joined; both times it came back by itself. The cause is not known.
- **Midnight:** several boards went into the new day on it, each with one new open day and every marked day kept.
- **Server away:** when the server was off for a minute, boards came back by themselves within two minutes, without a restart.
- **1.0.0 straight to it:** tried on two simulated boards that had been away for five months. Days, goal, colors and Wi-Fi stayed; after a power cut before the new version was confirmed, 1.0.0 came back.
- Not tried on a real board: a press during a cheer while today is still open (on a simulated board it recorded the day), and weeks on this version.
- The file under Releases is the same source, built by GitHub and not signed. It is for USB and for the board's own Wi-Fi. The same program built elsewhere has the same functions, each of the same size; GitHub's own file has not run on a real board.

## 2.2.3 on a real board (2026-12-27)

Boards in accounts, on the live server. The first one, an original board with large slots, got the signed full file:

- It installed 2.2.3 by itself: it asked, downloaded, restarted and had reported to the server within about 85 seconds. It kept the version only after the server had taken that report. The marked days stayed the same.
- All its connections worked after the update, and again after one ordinary restart. No call failed.
- In a test build of the same day, a press on the button during a friend's cheer counted the day at once, ended the cheer and played the check-in celebration. With the released file itself a press during a cheer was not tried.
- **Setup from empty:** a real board was wiped and set up over USB from the setup page, with Wi-Fi and account, without an error.
- The first midnight passed on several boards, and no day was lost.
- Once, a board that had lost its Wi-Fi did not get back by itself for 12 minutes. After a restart it was fine.
- Not tried: weeks on 2.2.3, and going back because the server can't be reached.
- More boards installed it by themselves over the internet, some the signed small file and some the full one: at the first try, in one to two minutes, and with all their days.
- Before the update, on 2.2.1, the first of the two boards had no traffic three times for some minutes, although it stayed on the Wi-Fi with a strong signal. It came back by itself or with a restart, and its days were safe. The cause is not known, and 2.2.3 is not shown to change it.
- The file under Releases is the same source, built by GitHub and not signed. It is for USB and for the board's own Wi-Fi. It ran on the test board and came back after an ordinary restart, with the account and the days.

## 2.2.2 over the internet: failed, never released (2026-12-27)

- The same test board, on 2.2.1, installed the signed 2.2.2 by itself: no tap, about a minute, all days kept.
- After that start it was on the Wi-Fi but reached nothing: every secure connection failed for 20 minutes. It kept the new version all the same, after 45 seconds. Then it left the Wi-Fi and joined it again, by its own rule for a silent network, and everything worked at once.
- The cause is not known. The same file reached the server after an ordinary restart.
- Repeated on the same board, six times with 2.2.1 and five times with 2.2.2: a full copy of the update (download, writing, restart on trial, going back). The fault did not come back in either version. In all 22 starts one call failed for lack of memory while two secure connections were open, and the next try worked.
- 2.2.3 changes the rule: a version from the internet is kept only once the server has taken a report from it, and during that time the board joins the Wi-Fi again every 4 minutes.
- Found while repeating it: when the board goes back to its old version, the last three or four columns can blink white for a moment. A plain restart does not show it. 2.2.3 stops drawing and turns the lights off first. On the next day the blink did not come back in several tries, with the old way either, so nobody can say yet that this cures it.
- In the first 10 to 15 seconds after a start, a search for Wi-Fi networks over USB can come back empty while the board joins its own network. Ask again after about 20 seconds. 2.2.3 no longer repeats an empty list.

### 2.2.3 on simulated boards (2026-12-27)

Three 2.2.1 boards installed it by themselves from a practice server, two with the full file and one with the small one.

- Nothing reachable after the update: the board joined the Wi-Fi again seven times, went back to 2.2.1 after 30 minutes, was online again, and did not fetch the file a second time that day. Two changes of today made with the button during those 30 minutes were still there, and a goal changed in the app meanwhile arrived afterwards.
- A version whose secure connections all fail: the old version came back after 30 minutes, every day the same.
- Six minutes without any answer, then the server again, whose first answer was thrown away: joined again by itself, reported again, kept.
- The plug pulled after 10 minutes of trial: 2.2.1 came back, every day the same.
- During the trial, holding the button for 5 seconds does not open the Wi-Fi setup. In a home whose network changed just then, wait until the old version is back, or unplug the board for a moment.
- The full and the small file, 30 minutes without a server: both went back, and both installed and kept the update a day later. Once 2.2.1 could not open the download that next day; it tried again the day after.
- The simulated board often hangs at a restart, so it was switched off and on there.
- On the real board, a test build whose restart hangs on purpose: the chip's own limit cut it off after 10 seconds, twice, and the days were the same.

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

- Everything in "Years of life in fast time" above. Most important: the clock chip keeps the time without power after this firmware has set it.
- The self-help: a new version going back because it can't reach the server, the restart of a stuck board, and the one restart in the night.
- A board in an account, started over with the 12-second hold and then used without the account; adding it from a second account, which should be refused; and the full erase by button, which should give a new ID.
- Power going away for more than a few minutes, and in the middle of an update. How long the clock chip keeps the time depends on its battery.
- Running for days or weeks. The final version ran only for a short test.
- A board built from the build guide, start to finish. A board without the light sensor.
- Edge, Firefox and Android phones.
- With a board built from the guide: the iPhone app, friends, and changing its Wi-Fi from the iPhone app. Friends and the app's messages passed on a simulated board.
- Power lost during an update over the internet, before the board has confirmed the new version. One try came too late: the board had confirmed already. On a simulated board the old version came back.
- A change made in the app while the board is off: it was not seen arriving on a real board, because the next change replaced it after 14 seconds.
- With 2.2.0: a new day while the art is on.
- The Wi-Fi rule of 2.2.1 with a real radio: a network saved with a password is not joined when it is open. The simulator only copies the rule. To try: a second access point with the same name and no password; a board saved with a password for an open network (it should stay off that network and say so in the USB log).
- The signature check of 2.2.1 refusing a file from the server (see the simulated boards above).

- What the supply gives during the start animation of a new board (`src/start_show.h`). By calculation it is little at the usual brightness.

## Known limits

- Up to 2.2.1, a board can take hours to come back online by itself after a network fault. Unplug it for a moment and plug it in again. The days are on the board and stay. Read in the code, not seen on a board. The version after it comes back within about 20 minutes to an hour.
- The rules for time zones and clock changes are part of the firmware. When a country changes them, its boards are an hour off until an update.
- Up to 2.2.0, Wi-Fi setup opened with a 5-second hold stays open on a board in an account, also after unplugging (five blue dots). To close it, go through "Wi-Fi and recovery" in the app with the same Wi-Fi. From 2.2.1, one press closes it.
- From 2.2.1, WEP routers don't work, and a board saved with a password for a network that has none goes offline after the update. Way out: hold the button 5 seconds and enter the Wi-Fi again without a password.
- After a firmware file is uploaded, holding the button does not cancel it. Without a press the board drops it after 3 minutes.
- Opening the board by its name (`http://addone-xxxx.local`) can take about 5 seconds on a Mac. The address with numbers, which the QR code uses, opens at once.
- A clock that jumps more than 30 days ahead is believed after 10 minutes, and old days can scroll away. If the board shows a wrong date, save on its Wi-Fi page within those 10 minutes.
- After more than 30 days without power, a press in the first 10 minutes is lost if the power goes again in that time.
- An update that starts but then hangs is not kept. Up to 2.1.3 the board does not restart by itself: unplug it, plug it in, and the old version is back. From 2.2.0 it restarts after 15 minutes.
- An update from the internet that can't reach the server goes back after 30 minutes, also when only the home's internet failed (from 2.2.3). The board tries it again another day.

## If something goes wrong

Install the release again over USB: that works even when the firmware on the board does not start. "Install" on the setup page keeps your days, "erase" starts fresh. If you tested something on this list, tell us in Discussions, whether it worked or not, and this page gets shorter.
