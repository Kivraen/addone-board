# What was tested, and what was not

Version 2.0.0, December 2026. An honest list, so you know where to be careful.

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
- The same board, first put back to version 1.0.0, then updated over the internet to a smaller 2.0.0 made for the first boards: about two minutes. Name, goal, colours, brightness and days were unchanged. After an unplug it came back by itself. A power cut during the update was not tried.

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

## Never tested on a real board

- Power going away for more than a few seconds, and in the middle of an update. How long the clock chip keeps the time depends on its battery.
- Running for days or weeks. The final version ran only for a short test.
- A board built from the build guide, start to finish. A board without the light sensor.
- Edge, Firefox and Android phones.
- With a self-built board: the iPhone app, friends, and changing its Wi-Fi from the iPhone app. Friends and the app's messages passed on a simulated board.
- An update over the internet for a self-built board. None has been sent yet.

## Known limits

- After a firmware file is uploaded, holding the button does not cancel it. Without a press the board drops it after 3 minutes.
- Opening the board by its name (`http://addone-xxxx.local`) can take about 5 seconds on a Mac. The address with numbers, which the QR code uses, opens at once.
- A clock that jumps more than 30 days ahead is believed after 10 minutes, and old days can scroll away. If the board shows a wrong date, save on its Wi-Fi page within those 10 minutes.
- After more than 30 days without power, a press in the first 10 minutes is lost if the power goes again in that time.
- An update that starts but then hangs is not kept, but the board does not restart by itself: unplug it, plug it in, and the old version is back. This was read from the code, not tried.

## If something goes wrong

Install the release again over USB: that works even when the firmware on the board does not start. "Install" on the setup page keeps your days, "erase" starts fresh. If you tested something on this list, tell us in Discussions, whether it worked or not, and this page gets shorter.
