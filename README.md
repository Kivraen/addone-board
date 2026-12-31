<p align="center">
  <img src="hardware/images/board-lit.jpg" alt="Photo of an AddOne board on a shelf: a white speckled case, a dark front with small blue lights shining through, and a black button on top" width="900"><br>
  <sub>Photo of one of the first boards, showing a weekly goal. The case you print now is a newer design, and a new board's lights are white.</sub>
</p>

<h1 align="center">AddOne</h1>

<p align="center"><strong>One habit. One button. A light for every day you did it.</strong></p>

<p align="center">
  <a href="https://justadd.one/">Website</a> ·
  <a href="hardware/README.md">Build guide</a> ·
  <a href="https://kivraen.github.io/addone-board/addone-assembly.mp4">See it come together</a> ·
  <a href="#what-works-and-what-doesnt">What works</a> ·
  <a href="#change-it-with-claude-or-codex">Change it</a> ·
  <a href="SUPPORT.md">Get help</a>
</p>

AddOne is a habit tracker you build yourself. It sits on a shelf or a desk with a grid of 8 by 21 lights and one big button. Do your habit, press the button, and today's light comes on. Five months of days stay in view, so you see how it is going every time you walk past.

<p align="center">
  <a href="https://youtu.be/kxAKPPrTUHc"><img src="assets/readme/build-video.jpg" alt="Watch the build video on YouTube. Picture made with AI: two hands hold a black AddOne board with rows of white and green lights" width="720"></a><br>
  <sub><b>Watch one being built</b>, almost 10 minutes. The build is real; this picture, the first 30 seconds and the voice are made with AI.<br>The video leaves out the measuring, and you must do it: <a href="hardware/README.md#check-everything-before-the-first-power">check everything before the first power</a>. Where the two differ, follow the <a href="hardware/README.md">build guide</a>.</sub>
</p>

| You want to | Start here |
| --- | --- |
| **Look before you build** | [Try the setup with a pretend board](https://kivraen.github.io/addone-board/try/), in your browser. Nothing to buy, no account |
| **Build one** | [The build guide](hardware/README.md): parts for about $75 to $105, a 3D printer, no soldering |
| **Change it** | [Open it in Claude or Codex](#change-it-with-claude-or-codex), or make [your first change by hand](CONTRIBUTING.md#your-first-change) |
| **Help the next builder** | [Small things that need doing](https://github.com/Kivraen/addone-board/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22), most of them without code |

**It works with the AddOne app.** Your board joins your account by itself during setup. Then you see it and change it from [the iPhone app](https://apps.apple.com/us/app/addone-habit-board/id6762540115) or from [the same app in a browser](https://app.justadd.one), on Android and on a computer too. You can follow the boards of friends, or of anyone else who shows theirs. It is all free.

<p align="center">
  <a href="https://apps.apple.com/us/app/addone-habit-board/id6762540115"><img src="assets/readme/app-store.svg" alt="Download on the App Store" height="52"></a><br><br>
  <a href="https://app.justadd.one">Open it in a browser</a>
</p>

**And it is yours, completely.** The habit and the days live on the board itself. If you don't want an account, skip it. If our server is gone one day, your board keeps counting.

> **It's a personal project, and I'm sharing it as it is.** Some parts are well tested, others aren't, and there will be mistakes. You work with electricity, heat and sharp tools, and nobody has certified this design as safe. Check every step yourself, and if you're not sure about one, ask somebody who knows electronics.
>
> **You build and use it at your own risk.** There is no warranty, and as far as the law allows, I'm not responsible if something doesn't work, breaks or hurts someone.
>
> This is one example, not the easiest, cheapest or best way to build it. It needs no soldering, for people who don't have the tools. Use the parts and methods you like, and change whatever you want. Write your own firmware, redraw the case, or turn it into something new. [What works and what doesn't](#what-works-and-what-doesnt) goes through it part by part.

## It helped me and a few friends. I hope it helps you too.

About a year ago I started going to the gym and wanted to see my progress. So I built a small board with a light for every day and one button to press. I had never made anything like it. Claude and ChatGPT helped me write the first firmware, and I learned the rest along the way.

It kept me going. I made a few more for friends, and some of them have used theirs for a year.

Now I'm sharing the whole project: the 3D model, the firmware, the app, the server, and the parts that aren't finished. Build one as it is, or turn it into something of your own. I hope you have as much fun with it as I did.

Kivraen

## What it does

<p align="center">
  <img src="assets/readme/board.svg" alt="Drawing of an AddOne board: a weekly goal of three days. Each column is a week, the newest on the left, with a green or red-orange light at the bottom" width="560">
</p>

- **One press a day.** The button marks today. Press again to undo it.
- **Two ways to count.** *Goal*, as in the drawing above, gives each week a column. The bottom light turns green when you reach the number of days you chose, and red-orange when the week ends without it. The setup suggests this, with three days a week. *Simple* lights one square per day, with no goal to reach.
- **Shows up in the app.** See your days anywhere, fix one you forgot, change the habit, the goal, the colours and the brightness. A press on the board shows up in the app, and a change in the app reaches the board.
- **Celebrates with you.** A short animation plays when you mark the day, a bigger one when you reach the week's goal. If you like, a piece of art then stays until the next day. Pick one in the app, take a new one each day, or draw your own.
- **On your Home Screen and Lock Screen.** The iPhone app has widgets for the board and this week's count.
- **See how others are doing.** Follow anyone, with no codes and no requests. Others can see your board too, if you like: the setup says who will see it, and you can hide it whenever you want. [Who sees what](SECURITY.md#who-sees-your-board)
- **Works without all that.** You can set a board up with no account. On your home Wi-Fi it then has a small page of its own for the basics. Without Wi-Fi it just counts.

<p align="center">
  <img src="assets/readme/case-colours-render.jpg" alt="3D render of AddOne boards in cases of different colours, each showing a weekly goal: white days, with a green or red-orange light under every finished week" width="800"><br>
  <sub>3D render, not a photo. Print the case in any colour. These boards show weekly goals.</sub>
</p>

## Build one

You need a 3D printer with a 256 mm bed (for the acrylic front it must also change filament by itself, because the light grid has two colours), a multimeter, a USB cable, and a computer with Chrome or Edge. No soldering with the parts we list.

1. **Order the parts.** The [build guide](hardware/README.md) has the list. Check the parts when they arrive: you cannot return the LED panel after you cut it. The same steps with pictures and short clips are on [the website](https://justadd.one/build/).
2. **Print the case.** The print files are in [`hardware/`](hardware/README.md#2-print-the-case), also as a Bambu Studio project. Try your parts in the small test pieces first.
3. **Assemble it.** Cut the LED panel to 21 columns before anything is connected, then put the parts together and connect the wires. The case stays open, with the front half beside it, and the three wires from the panel to the ESP32 stay off until setup is done.
4. **Connect it to a computer.** Take the 5 V supply out of the wall first, then plug a USB cable into the ESP32. The guide shows [which line to choose](hardware/README.md#choose-your-board-in-the-small-window) when the browser asks for your board.
5. **Set it up.** Open [the setup page](https://app.justadd.one/setup/) in Chrome or Edge. First choose how to use the board. **With the app**, you sign in with your email and the board joins your free account. **Without an account**, it has a simple page on your home Wi-Fi, and you can add it to an account later without losing a day. The page then installs the software, so you install nothing on your computer, and asks for your home Wi-Fi and your habit. Then unplug USB, follow the guide's [first power-on](hardware/README.md#first-power-on), test the board and close it.
6. **Use it.** Press the button once a day.

To plug USB into a finished board later, unplug its 5 V supply first. The other plugs stay on. Don't run a finished board from a computer's USB port at full brightness. The guide explains [how](hardware/README.md#if-you-ever-need-usb-again).

<p align="center">
  <img src="hardware/images/exploded.png" alt="Drawing of the parts from the 3D model: front, light grid, LED panel, tray with wire clips, case and button" width="760"><br>
  <sub>The parts, front to back, from the 3D model. The electronics are not shown.</sub>
</p>

The main parts are a classic ESP32 board (4 MB flash), 168 addressable LEDs, a push button, a clock module, a 5 V supply, about 350 g of PETG and a front of transparent gray acrylic, 237 x 91 x 3 mm. The guide has a template for cutting it.

About $75 to $105 for the special parts, if you have the basics at home: filament, tools, wire, tape, glue and small screws. US prices, December 2026, before tax and shipping. An acrylic front is extra. Count on about $190 if you have none of the small things.

Built one, or stuck halfway? Post it in [Discussions](../../discussions). Different colours, sizes and cases are very welcome.

## What works and what doesn't

| Part | Where it stands |
| --- | --- |
| **The idea** | Friends used earlier boards for a year |
| **The firmware: days, button, dates, lights** | Tried on a real board, one of the older ones. The final version ran there only for a short test, not for days. [What was tested and what was not](firmware/TESTED.md) |
| **Setting it up in the browser** | Worked on a real board, in Chrome on a Mac. Other browsers and computers are not tried |
| **Without an account: the board's own Wi-Fi** | Changing settings and installing an update worked on a real board. Read [what protects it](SECURITY.md#the-boards-own-wi-fi) |
| **Unplugging it** | A real board came back with its habit and the right time after about ten seconds without power, and another one after more than a minute. Hours are not tried |
| **The 3D model, print files and wiring** | Checked on a computer. The wiring follows the boards I built. One board has been printed from this project, and it works. The light grid and the wire clips were corrected on 24 December 2026, probably after that print. Nobody has built one with the guide from start to finish. It lists [what nobody has tested](hardware/README.md#what-nobody-has-tested-yet), so print the small test pieces first |
| **Without an account: the board's page on your home Wi-Fi** | Worked on a real board, from a phone and a laptop, in one home and for a short time. Read [what protects it](SECURITY.md#on-your-home-wi-fi) |
| **Joining an account, and the app** | Worked on a real board on 23 December 2026. It joined an account from the setup page by itself. A press on the button showed in the app, and a change in the app reached the board, each within about a second. That was one board, on one evening. On 27 December a wiped board was set up the same way with version 2.2.3, without an error |
| **Updates over the internet** | One of the first boards went from version 1.0.0 to 2.0.0 this way and kept its habit, settings and days. It got a smaller build, made for those boards. Another one went from 2.1.3 to 2.2.0 and then to 2.2.1, and kept its days each time. The full build, the one you install here, went onto a real board this way too, as versions 2.2.0, 2.2.3, 2.3.0 and 2.4.0. Version 2.4.0 ran only on a few boards, since 30 December 2026, and was not released: boards in daily use took it and kept their days, but colors could be wrong on a dim board. The code here is 2.4.1, which corrects that. It runs on one board in daily use since 31 December 2026, which kept its days. It is not released yet. The newest release is 2.3.0. In 2.0.0 an update can get stuck: tap Install once, unplug the board and plug it in again. Nobody has pulled the plug on a real board during an update |
| **The app in a browser** | Tried in Chrome on a Mac. Android phones, Safari and Firefox are not tried |
| **The iPhone app** | The App Store version shows and controls a board that is in your account. Version 2.0.1 also added a board: one of the first boards, erased and with the firmware from here, joined a home Wi-Fi and an account from an iPhone. That was one board, once, with the test version of 2.0.1. The firmware itself goes on over USB, with the setup page. New in version 2.9.0: friends can nudge each other with a short message, and widgets can update while the app is closed. A board blinks for a nudge from firmware 2.3.0 on. The code here is version 2.13.3, which can be newer than the one in the App Store: Home shows how the friends you follow do this week, you can put them in your own order, and boards with firmware 2.4.0 or newer get six new celebrations. Nobody has built the app from this copy yet |
| **Following people** | New, and nobody has used it for long yet. It is in the browser app, and in the iPhone app since version 2.0.1 |
| **Your own server** | [The guide](Docs/SELF_HOSTING.md) was never followed from start to finish |

## Change it with Claude or Codex

I built this with AI, and you can change it the same way. Clone the repository, open it in Claude Code or Codex, and say what you want:

```sh
git clone --depth 1 https://github.com/Kivraen/addone-board.git
cd addone-board
claude      # or: codex
```

- "Help me build this board, one step at a time."
- "My ESP32 board is wider. Change the tray so it fits."
- "Make the lights do something silly when I finish a week."
- "Add a second screen that shows my longest streak."

[AGENTS.md](AGENTS.md) tells your agent where everything is, how to build and test it, and what to be careful with. An agent cannot see your wiring, so check it yourself with a multimeter.

### Change anything, keep the core

New screens, colours, animations, sensors, cases: do whatever you want. The 3D model is parametric, so you change a number and the parts follow. [Change the model](hardware/CHANGE-THE-MODEL.md) shows how. Only a small part has to stay the same if your board should keep working with the app: the 8 by 21 grid, what counts as on and off, and the code that talks to the app. We call that **the core**, and [Docs/CORE.md](Docs/CORE.md) lists exactly what it is. If you don't need the app, change the core too. Your board works without it.

## Yours to keep

Everything a board needs is in this repository and in each [release](../../releases). The release has a zip with the firmware and a setup page in a single file. Open that file in Chrome or Edge and it installs a board with no internet, no website and no account. Save a copy and you can still build and repair boards years from now. The app and the server are here too, so you can [run your own](Docs/SELF_HOSTING.md).

## What is in this repository

| Folder | What it is |
| --- | --- |
| [`hardware/`](hardware/README.md) | 3D model, print files, front plate, wiring and build guide |
| [`firmware/`](firmware/README.md) | The board's software (ESP32, PlatformIO, Arduino) |
| [`web/setup/`](web/setup/README.md) | The browser page that installs the firmware and sets a board up |
| `web/board/` | Part of the page the board shows itself: joining your home Wi-Fi |
| `app/`, `components/`, `hooks/`, `lib/`, `providers/`, `store/` | The app (Expo, React Native) |
| `supabase/` | The database and its security tests |
| [`services/realtime-gateway/`](services/realtime-gateway/README.md) | Service that delivers changes from the app to boards |
| `web/app/` | The app as a website |
| `tools/`, `tests/` | Release tool and tests |
| [`Docs/`](Docs/README.md) | How AddOne behaves, and how the board, app and server talk to each other |

The board is always right about its own days. The server keeps a copy of what the board confirms, and the app shows that copy.

## Work on the code

You need Node 22 (22.13 or newer) or Node 24 (24.3 or newer).

```sh
npm ci                           # it lists known problems in packages; you can go on
npm test                         # app, setup page and gateway, about a minute
npm run typecheck
firmware/test/host/run.sh        # firmware logic on your computer, needs a C++ compiler and Python 3
tools/run-security-sql-tests.sh  # database rules, needs Docker
```

Try the setup page with a pretend board, no hardware needed:

```sh
ADDONE_SETUP_CONFIG=none node web/setup/build.mjs && node web/setup/serve.mjs
# then open http://localhost:5174/?fake=board
```

Build the firmware with PlatformIO: `pio run -e addone-esp32dev-public` in `firmware/`. That is the build people install. It talks to the AddOne server only if you add the board to an account.

`npm run web` starts the app with sample data when no server is configured.

[CONTRIBUTING.md](CONTRIBUTING.md) walks you through a first change.

## Help, and what to expect

One person made this, in their free time, and is not working on it every day any more. Questions may wait, and some will not get an answer. So the guide, the tests and [AGENTS.md](AGENTS.md) are written to get you through without me, and other builders in [Discussions](../../discussions) may know more than I do. You can always make your own copy and take it further. [SUPPORT.md](SUPPORT.md) says where to ask, and what happens if our server is ever switched off.

## Licence

- **Code:** [MIT](LICENSE), which is open source.
- **3D model, print files, photos and build guide** (everything in `hardware/`, and the pictures in `assets/readme/`, except Apple's App Store badge): [CC BY-NC-SA 4.0](hardware/LICENSE). Free for personal use: print it, change it, and build boards for yourself and your friends. Credit "AddOne by Kivraen" with a link to https://github.com/Kivraen/addone-board, and share your changed version under the same licence. **Please do not sell** boards, kits, prints or files made from it. Want to do something commercial? Ask first in [Discussions](../../discussions).
- Third-party code keeps its own licence. For example, `web/setup/vendor/esptool-js/` is Apache-2.0 and the Rubik font in `assets/fonts/` is under the SIL Open Font License. The firmware file contains the Arduino core for ESP32 (LGPL-2.1), parts of ESP-IDF (Apache-2.0), and ArduinoJson, FastLED and PubSubClient (MIT); up to version 2.2.1 also RTClib and Adafruit BusIO (MIT). `firmware/platformio.ini` names the exact versions.
- Apple, the Apple logo and iPhone are trademarks of Apple Inc. App Store is a service mark of Apple Inc. The badge in `assets/readme/app-store.svg` belongs to Apple and is not covered by the licences above.

Found a security problem? Please read [SECURITY.md](SECURITY.md) first.
