# Fix your board

<!-- Written by help/write.mjs from help/faults.mjs. Change the words there. -->

Pick what you see, and find the likely cause, a safe way to check it and the fix. The same is on [the website](https://justadd.one/fix/), which is easier on a phone. The wires have the numbers from [the wiring table](README.md#connect-the-wires).

**Hot, a smell or smoke? Stop here first.** Take the supply out of the wall, or USB out of the computer. Pull at that end, and don't touch the hot part. **If something burns, get away from it and call the fire service.** Don't plug it in again to see if it is still there. Then go to [Something is hot, smells, smokes or whistles](#something-is-hot-smells-smokes-or-whistles).

## Before you touch a wire

- **Both are out:** the 5 V supply is out of the wall **and** USB is out of the computer. Never have both connected.
- **Measure instead of trying.** 5 V on the wrong pin destroys the ESP32 at once. Every check here is done without power, unless it says otherwise. [How to use a multimeter](README.md#how-to-use-a-multimeter).
- **Is the case closed?** The four screws at the back come out, and the front half should come out, together with the dark front. If the dark front is glued to the case, as this guide said until 26 December 2026, that glue has to be cut first. We have not tried to open a board after its front was glued on. [How to open it](README.md#if-you-ever-need-usb-again).
- **Change one thing at a time**, and check the plug or wire you moved before the power comes back.

## The words and letters

- **Wires 1 to 13 and connectors A to E** are in [the wiring table](README.md#connect-the-wires). The supply comes in through wires 1 and 2 and connectors **A** (5V) and **B** (GND). **C** (5V) and **D** (GND) carry the power on from the panel to the ESP32, and **E** carries the data.
- **ESP32:** the small computer. It sits on the **expansion board**, the bigger board with all the pins.
- **S, V, G:** the three rows of pins on the expansion board: signal, 3.3 V and ground (GND). **D5** is the same pin as GPIO 5.
- **DIN and DOUT:** the names beside the solder dots on the back of the panel. Data goes in at DIN.
- **C, NO, NC:** the button's contacts. C and NO are joined only while you press, C and NC only while you don't. No letters on yours? The multimeter tells you.
- **Beep:** a steady beep of the multimeter, which means that two points are joined. A short chirp that stops at once doesn't count.

## Start with this ten-second test

**This is for a board that has been through [First power-on](README.md#first-power-on).** If you haven't done the checks there, do them first. Unplug the board, wait a few seconds and plug it in again, **with your hands off the button**. Watch the middle of the lights. Every start shows four lights for about a second, one after the other:

<img src="images/lights/start.svg" width="466" alt="Four lights in the middle, like a small tick: pink, mint, lime and, higher up on the right, orange">

- **They look like this:** the supply, the ESP32, its software, the data wire and the direction of the panel are all fine. From firmware 2.2.3 on, a board without a marked day shows white lights and the logo for about 6 seconds after them. That is normal. If it is dark afterwards, the board only has nothing to show yet.
- **Nothing lights up:** go to [The lights stay dark](#the-lights-stay-dark).
- **Your days show, but some or all of the four are missing:** go to [Some lights stay dark](#some-lights-stay-dark).
- **They are in another place, order or colour:** go to [The picture is upside down, mirrored or scattered](#the-picture-is-upside-down-mirrored-or-scattered) or [The colours or the brightness are wrong](#the-colours-or-the-brightness-are-wrong).
- **They come back again and again:** go to [The board keeps restarting](#the-board-keeps-restarting).
- **A blue or red tick comes first:** unplug now, and go to [A blue or red tick, or a red frame](#a-blue-or-red-tick-or-a-red-frame).

## What do you see?

- **The lights:** [The lights stay dark](#the-lights-stay-dark) · [The picture is upside down, mirrored or scattered](#the-picture-is-upside-down-mirrored-or-scattered) · [The colours or the brightness are wrong](#the-colours-or-the-brightness-are-wrong) · [Some lights stay dark](#some-lights-stay-dark) · [The lights flicker](#the-lights-flicker) · [The board keeps restarting](#the-board-keeps-restarting) · [An orange exclamation mark](#an-orange-exclamation-mark) · [Numbers, or blue, green or red lights in the middle](#numbers-or-blue-green-or-red-lights-in-the-middle)
- **The button:** [The button does nothing](#the-button-does-nothing) · [Pressing the button restarts the board](#pressing-the-button-restarts-the-board) · [A blue or red tick, or a red frame](#a-blue-or-red-tick-or-a-red-frame)
- **The computer and the setup page:** [The computer doesn't find the board](#the-computer-doesnt-find-the-board) · [The setup page stops with a message](#the-setup-page-stops-with-a-message)
- **Wi-Fi, the app and the board's page:** [The board can't get on my Wi-Fi, or I have a new router](#the-board-cant-get-on-my-wi-fi-or-i-have-a-new-router) · [The board isn't in the app, or it says Offline](#the-board-isnt-in-the-app-or-it-says-offline) · [The board's own page doesn't open](#the-boards-own-page-doesnt-open) · [My days are gone](#my-days-are-gone) · [An update doesn't stay on the board](#an-update-doesnt-stay-on-the-board) · [The wrong day or time](#the-wrong-day-or-time)
- **While you build:** [A check with the multimeter is wrong](#a-check-with-the-multimeter-is-wrong) · [The parts don't fit together, or come apart](#the-parts-dont-fit-together-or-come-apart) · [Something is hot, smells, smokes or whistles](#something-is-hot-smells-smokes-or-whistles)

The most likely cause comes first. **Most of these faults have not happened to a real board yet**, so every line ends with how we know it. Of the 121 causes, 8 were seen on a real board and 11 were tried with the real software on a simulated board. The rest was read in the software, comes from somebody else's page, or was worked out from the wiring. The pictures are drawn from the software, much brighter than a new board.

## The lights

### The lights stay dark

First do the [ten-second test](#start-with-this-ten-second-test). Watch closely, because a new board is dim.

1. **The four start lights appear, and then it is dark: nothing is broken.** From firmware 2.2.3 on, a start animation can play in between. The start lights prove that power and data reach the panel. A new board has no days yet, so it has nothing to show. **What to do:** Press the button once. Today's light comes on, in the left column in Goal mode. *(seen on a real board)*
2. **You are on USB and the plugs of wires 5, 6 and 7 are still off: nothing is broken.** The panel has no power then. It stays dark during the whole setup of a new build. **What to do:** Finish the setup, and then follow [First power-on](README.md#first-power-on). *(worked out, not seen yet)*
3. **You are on USB, and the ESP32 has no light either.** Most ESP32 boards have a small red light that is on while they have power. **What to do:** It is probably the cable. Go to [The computer doesn't find the board](#the-computer-doesnt-find-the-board). *(from [this page](https://learn.adafruit.com/resistor-fixer-case))*
4. **The software is not on the ESP32 yet.** You never got to the end of the [setup page](https://app.justadd.one/setup/), where it says that your board is ready. **What to do:** Take the supply out of the wall, plug in USB and let the page install it. *(read in the software)*
5. **The supply is in, but no power reaches the ESP32.** The small red light on the ESP32 is dark too. You can see it when the case is open. (This check is with power: only look, and touch nothing.) It works on USB and is dead on the supply? That fits too. **What to do:** Unplug, and pull gently at every wire in connectors A, B, C and D, and at the plugs of wires 6 and 7. A wire that moves was the fault: strip 11 mm, push it in all the way and [make the joint again](README.md#joining-the-wires). 5V and GND must not beep together before the power comes back. Nothing moves? Take plugs 5, 6 and 7 off, and measure again from the start of [First power-on](README.md#first-power-on): first the supply alone, then the panel. *(worked out, not seen yet)*
6. **A short circuit makes the supply switch off.** The supply clicks, or its own light blinks. Unplug it. If the panel's 5V and GND beep together, that is it. **What to do:** Go to [A check with the multimeter is wrong](#a-check-with-the-multimeter-is-wrong). Leave it unplugged until you have found the contact. *(worked out, not seen yet)*
7. **The ESP32 has power, but its data doesn't reach the panel.** The small red light on the ESP32 is on. On the supply, its power comes through the panel, so the panel has power too. Most likely it is wire 5. **What to do:** Unplug. Wire 5 belongs on **D5** (GPIO 5), in the row marked **S**. One pin to the side, or in row V or G, the panel stays dark. Then read the name beside the solder dot where wire 5 ends on the panel. **DOUT**? That is the next cause. **DIN**? It must beep with D5 on the ESP32. (Not with a resistor or level shifter in the data wire: there it stays silent, although all is well.) No beep: pull at the wires in connector E, and [make the joint again](README.md#joining-the-wires) if one moves. *(worked out, not seen yet)*
8. **The wrong end of the panel was kept after cutting.** Look at the back of the panel, where wire 5 ends. The solder dot must be named **DIN**. If it says **DOUT**, the data goes in at the wrong end. **What to do:** Compare it with the picture in [the cutting steps](README.md#cut-the-panel-first) before you buy anything. If it really is DOUT, you need a new panel, cut [the way the guide shows](README.md#cut-the-panel-first). The piece you have can't simply be turned around: its first column runs from the bottom up. *(from [this page](https://learn.adafruit.com/adafruit-neopixel-uberguide/basic-connections))*
9. **The first light of the panel is broken.** Everything else is right, and it is still dark. All data goes through the first light, so when it is broken, the rest gets nothing. **What to do:** You need a new panel. Think of this last. *(from [this page](https://learn.adafruit.com/adafruit-neopixel-uberguide/best-practices))*
10. **The ESP32 is broken, for example because it once had 5 V on a 3.3V pin.** Unplug the supply and take plugs 5, 6 and 7 off. Plug in USB. The computer doesn't find the ESP32 any more, or its metal box gets hot. Try a second cable first: one that also moves files, with the wide USB-A plug on the computer's side. **What to do:** Find out why before you put a new one in: do [every check before the first power](README.md#check-everything-before-the-first-power) again. *(worked out, not seen yet)*

### The picture is upside down, mirrored or scattered

Compare the four start lights. They are the same on every board.

| Right | Panel turned around | Other kind of panel |
|---|---|---|
| <img src="images/lights/start.svg" width="233" alt="Four lights in the middle, like a small tick: pink, mint, lime and, higher up on the right, orange"> | <img src="images/lights/start-turned.svg" width="233" alt="The tick upside down, with the pink light on the right and orange low on the left"> | <img src="images/lights/start-bottom.svg" width="233" alt="The tick upside down, with the pink light still on the left and orange low on the right"> |

| Other kind of panel, turned | Panel without a zigzag |
|---|---|
| <img src="images/lights/start-mirrored.svg" width="233" alt="The tick the right way up but mirrored: pink on the right, orange high on the left"> | <img src="images/lights/start-scattered.svg" width="233" alt="The tick in pieces: pink, lime and orange in one row, and mint alone two rows lower"> |

1. **Pink is on the right and the tick is upside down: the panel lies the wrong way round.** Today's light comes on in the right column. The orange mark stands on its head, with its small sign on the left. **What to do:** Unplug, take the front half out and lift the tray off. Turn the panel by half a turn: the first light, next to DIN, belongs at the **top left** seen from the front. [Step 2 of the assembly](README.md#put-the-parts-together). Turn it slowly with its wires, and if one is too short, open its lever instead of pulling. An orange mark can still be there afterwards: it has [its own reason](#an-orange-exclamation-mark). *(read in the software)*
2. **The tick is upside down with pink on the left, or upright and mirrored: it is another kind of panel.** Its arrows start at the bottom left instead of the top left. Turning the panel only changes one wrong picture into the other. **What to do:** Send it back, and use a panel whose arrows start at the top left. Or keep it and change the software. Lay the panel so that pink is on the left. Then, in `logicalToIndex_` in `firmware/src/board_renderer.cpp`, replace `(col % 2) == 0` with `(col % 2) == 1`. [How to put your own software on](../firmware/README.md). Put `-mine` in its version number: then the board refuses our updates. Without that, an update brings the wrong picture back. *(read in the software)*
3. **The picture falls to pieces: the panel's columns all run the same way.** Every second column is upside down, because the panel has no zigzag. **What to do:** Use a panel with a zigzag, like the one in the parts list. Or change the software, in the same place as above: replace `(col % 2) == 0` with `true`. *(read in the software)*

### The colours or the brightness are wrong

The start lights are pink, mint, lime and orange, from left to right.

| Right | Red and green swapped |
|---|---|
| <img src="images/lights/start.svg" width="233" alt="Four lights in the middle, like a small tick: pink, mint, lime and, higher up on the right, orange"> | <img src="images/lights/start-swapped.svg" width="233" alt="The tick in the right place with wrong colours: green, pink, amber and lime"> |

1. **The lights are very dim, or too bright: nothing is broken.** A new board starts at a quarter of its brightness, so it doesn't light up the room. **What to do:** Change it in the app, or on [the board's page at home](README.md#at-home-on-the-boards-page). Without home Wi-Fi you can't change it. *(read in the software)*
2. **The start lights are green, pink, amber and lime: your panel takes red and green in the other order.** White days look right, and a week that the app shows in green is red-orange on the board. Nothing is damaged. **What to do:** One word in the software: in `begin()` in `firmware/src/board_renderer.cpp`, replace `NEOPIXEL, Config::kLedPin` with `WS2812B, Config::kLedPin, RGB`. [How to put your own software on](../firmware/README.md). Put `-mine` in its version number: then the board refuses our updates. Without that, an update brings the wrong picture back. You can also live with it: your days are right. But its messages swap colours too, so a **red** warning then looks **green**. *(read in the software)*
3. **A green or red-orange light under a week, and the start lights are right: nothing is broken.** In Goal mode the bottom light is green when you reached the week's goal, and red-orange when a finished week missed it. The app shows the same. *(read in the software)*
4. **The lights look dull or foggy since the front went on.** Acrylic comes with a protective film on **both** sides. Look at the edge from the side: is there a thin layer on the back too, or did glue spread over it? **What to do:** Film: the front has to come off once more, and its film with it. A bigger supply doesn't help. *(worked out, not seen yet)*
5. **Squares beside a lit one glow too, only weaker: light leaks past the grid.** They have the same colour and go off together with it, and the app shows only one day. The wiring is fine. **What to do:** The panel probably doesn't lie flat in the light grid. Go to [The parts don't fit together, or come apart](#the-parts-dont-fit-together-or-come-apart). *(worked out, not seen yet)*
6. **The colours change by themselves or look random.** The data arrives damaged. **What to do:** Go to [The lights flicker](#the-lights-flicker). *(worked out, not seen yet)*
7. **The right side looks yellow or brown when many lights are on.** Too little voltage arrives there, often because of a loose or thin power wire. **What to do:** Unplug, and pull at every wire in A and B. Make a joint that moves again. *(from [this page](https://learn.adafruit.com/adafruit-neopixel-uberguide/powering-neopixels))*

### Some lights stay dark

The data goes down the first column, up the second, down the third, and so on. A light that breaks stops everything after it.

1. **There is no day there: nothing is broken.** Only days with a press are lit. In Goal mode each column is a week, with Monday at the top and this week on the left. So a first press on a Saturday lights the sixth light, and the five above it stay dark. The bottom light is for the week's goal. *(seen on a real board)*
2. **From one light on, everything to the right is dark. Or old weeks go dark, one more every week.** The app or the board's page still has all your days. The start lights tell you roughly where the fault is: from the left, pink sits in column 10, mint in 11, lime in 12 and orange in 13. The fault is just after the last one that shows. If none shows, but today's light works in the left column, it is before column 10. **What to do:** Unplug, take the front half out and lift the tray off. Look at that place from the front and the back for a scratch, a bend, or a wire or screw that presses on it. **Did the board fall?** Then also pull at every power wire, and check that 5V and GND don't beep together, before the power comes back. A broken light needs somebody who can solder tiny parts, or a new panel. *(from [this page](https://learn.adafruit.com/adafruit-neopixel-uberguide/best-practices))*
3. **Only the last column is dark, or part of it.** The cut was too close to it. **What to do:** Unplug and look at the cut edge. 5V and GND must not beep together, and tape must cover the whole edge on both sides. Then you can keep using the rest. *(worked out, not seen yet)*
4. **One single light is dark, and the ones after it work.** Press the button on a day that belongs there, to be sure it should be on. Then the light itself is broken, or something covers it from the front. **What to do:** Look into its square in the light grid. If it is the light, you can live with it: the data still gets through. *(worked out, not seen yet)*

### The lights flicker

If anything is also warm or smells, unplug it and go to [Something is hot, smells, smokes or whistles](#something-is-hot-smells-smokes-or-whistles).

1. **It moves for a few seconds after a press, or when a friend did their habit: nothing is broken.** Those are the animations. You can change them in the app. *(seen on a real board)*
2. **A ground wire or the data wire is loose.** Unplug, and pull gently at wires 2, 4 and 7 (GND) and at wire 5 (data), at both ends. **What to do:** Make a wire that moves again. Wire 5 must sit on D5, row S: beside it, the panel hears only noise. *(from [this page](https://learn.adafruit.com/adafruit-neopixel-uberguide/basic-connections))*
3. **The panel doesn't understand the 3.3 V signal well.** All wires are firm, and it still flickers. **What to do:** Try the three small parts in [If the lights flicker](README.md#if-the-lights-flicker), one at a time and in that order. *(from [this page](https://learn.adafruit.com/adafruit-neopixel-uberguide/best-practices))*

### The board keeps restarting

The four start lights come back by themselves. Once, after an update or a setup, is normal. An update can also install by itself. It restarts the board once, or twice if the board goes back to its old version.

1. **It happens when you press the button.** It never happens without a press. **What to do:** Go to [Pressing the button restarts the board](#pressing-the-button-restarts-the-board). *(worked out, not seen yet)*
2. **It is on USB, and the computer gives too little power.** The computer may warn about it. It happens more when many lights are on. **What to do:** Use a USB port of the computer itself, not a hub, and a short cable. If it goes on, take USB out, and then take the panel's three plugs (**5V**, **GND** and **GPIO 5**) off, as [the guide describes](README.md#if-you-ever-need-usb-again). They must touch nothing while they are off. *(worked out, not seen yet)*
3. **It is on the supply, and a power wire is loose.** It gets worse when you move the board or when many lights are on. Unplug, and pull at every wire in A, B, C and D and at plugs 6 and 7. A crimp connector (a metal tube you squeeze) that is too big for the wire looks fine and still lets it slip. **What to do:** **Leave it unplugged until this is done**, because a loose power wire can get hot or touch another. Make the joint again. [How to join the wires](README.md#joining-the-wires). *(worked out, not seen yet)*
4. **The supply's plug doesn't fit the socket.** It happens when somebody bumps the table or touches the cable. The plug sits loose, or gets warm. Many supplies have a plug of 5.5 x **2.5** mm. It looks the same and goes in, but it hardly touches the 2.1 mm pin. **What to do:** Don't use this supply any more, because a bad contact can get hot. Use [one with a 5.5 x 2.1 mm plug](README.md#the-power-supply). *(worked out, not seen yet)*
5. **The supply is too weak.** Did it get another supply, for example after moving? Its label must say 5 V and 3 A or more. The one of a router or phone is often too small. It can work with few lights and fail once many are on or the brightness is up. **What to do:** Unplug it and use [a supply that fits](README.md#the-power-supply). Exactly 3 A needs no fuse, more than 3 A does. *(worked out, not seen yet)*
6. **The software is damaged.** It also restarts on USB with the panel's 5V, GND and GPIO 5 plugs off. **What to do:** Install it again on the [setup page](https://app.justadd.one/setup/). Your days stay if you don't choose to erase the board. *(worked out, not seen yet)*

### An orange exclamation mark

The board doesn't know what day it is. Your days are safe. **The button does nothing until the mark is gone.** The small sign beside it says how far the board got:

| Amber sign: not on your Wi-Fi | Green sign: on your Wi-Fi, but no time from the internet yet |
|---|---|
| <img src="images/lights/mark-amber.svg" width="233" alt="An orange exclamation mark in the middle, and a small amber Wi-Fi sign to its right"> | <img src="images/lights/mark-green.svg" width="233" alt="An orange exclamation mark in the middle, and a small green Wi-Fi sign to its right"> |

1. **It comes back every time the board was unplugged: the clock doesn't keep the time.** With home Wi-Fi the mark goes away by itself after a minute or so, and comes back the next time. Unplug and look at the clock. Is there a battery in it, with + where the holder shows +? It must say **CR2032** and sit tight. A CR2025 or CR2016 is as wide but thinner, so it makes bad contact, even when it is new. Then compare wires 10 to 13 with [the table](README.md#connect-the-wires): SCL on D22, SDA on D21, both in row S, VCC on D21 row V and GND on D21 row G. SCL and SDA swapped looks almost right and gives exactly this fault. **What to do:** **Is the battery warm, thick or empty after a few weeks?** Then don't put a new one in yet: go to [Something is hot, smells, smokes or whistles](#something-is-hot-smells-smokes-or-whistles). First VCC must beep with the ESP32's 3V3 and **not** with VIN. If it beeps with VIN, the yellow jumper on the expansion board is on 5V and belongs on 3V3. Then change the battery (CR2032) or move the wire, and set the clock once. Without an account, the setup page also says if it found the clock chip. *(tried on a simulated board)*
2. **It is there for the first time, and the board has no Wi-Fi: its clock lost the time.** The sign is amber, and you use the board without home Wi-Fi. **What to do:** [Set the clock](README.md#change-the-habit-or-set-the-clock) with your phone. It takes a minute. *(tried on a simulated board)*
3. **The board should be on your Wi-Fi, but isn't.** The sign is amber. Is the router on? Did its name or password change? **What to do:** Once the board is back on the Wi-Fi, the mark goes away by itself. New router or password: [in an account](README.md#in-an-account-use-the-app), or [without one](README.md#add-or-change-the-home-wi-fi). *(read in the software)*
4. **The Wi-Fi works, but not the internet behind it.** The sign is green and stays for more than a few minutes. Try a website on a phone in the same Wi-Fi, with mobile data off. **What to do:** Is the internet out? Then just wait, and the mark goes away by itself afterwards. If only the board has no internet, look for a router setting that blocks new devices or time servers. A clock with a good battery keeps the time through all this, so check it later, as in the first point. *(read in the software)*
5. **The clock is 4 or more days behind your newest day.** You had set a wrong date, or the battery was empty for a while. **What to do:** [Set the clock](README.md#change-the-habit-or-set-the-clock). Your days stay. *(read in the software)*
6. **It looks like the letter i, or its small sign is on the left: the mark is upside down.** Then the panel is the first problem, and there is a second one, because the mark shouldn't be there at all. **What to do:** First go to [The picture is upside down, mirrored or scattered](#the-picture-is-upside-down-mirrored-or-scattered). Then come back for the mark itself. *(read in the software)*

### Numbers, or blue, green or red lights in the middle

These are messages from the board, not faults. Find the one you see:

| Waiting for setup | Blue: its own Wi-Fi is open, or it is joining yours | Green: it is on your Wi-Fi |
|---|---|---|
| <img src="images/lights/waiting.svg" width="233" alt="One blue light in the middle and a turquoise light in each corner"> | <img src="images/lights/blue.svg" width="233" alt="One blue light in the middle"> | <img src="images/lights/green.svg" width="233" alt="One green light in the middle"> |

| Red: something was refused or failed |
|---|
| <img src="images/lights/red.svg" width="233" alt="One red light in the middle"> |

1. **Five lights, or one steady blue one: the board's own Wi-Fi is open.** A new board waits like this for its setup. A board you already use shows it after somebody held the button for 5 seconds. **It comes a few seconds after every press?** Then the button stays in: go to [The button does nothing](#the-button-does-nothing). **What to do:** To close it without changing anything, hold the button for 5 seconds again, or stay off its Wi-Fi for 5 minutes. **Your days don't come back?** Then the board was probably cleared: go to [My days are gone](#my-days-are-gone). *(seen on a real board)*
2. **One blue light that gets brighter and darker: the board is joining your Wi-Fi.** This usually takes less than a minute. **What to do:** After five minutes, go to [The board can't get on my Wi-Fi, or I have a new router](#the-board-cant-get-on-my-wi-fi-or-i-have-a-new-router). *(seen on a real board)*
3. **A red light for about a second, and then blue again or your normal days.** The Wi-Fi refused the password three times, or the setup was refused or cancelled. **What to do:** The setup page says which one it was. For the password, go to [The board can't get on my Wi-Fi, or I have a new router](#the-board-cant-get-on-my-wi-fi-or-i-have-a-new-router). *(read in the software)*
4. **A red light that flashes every 4 seconds, and never stops.** The board can't read its own memory. **What to do:** Connect it [over USB](README.md#if-you-ever-need-usb-again) and choose **Start fresh** on the setup page. That erases the board, with the days on it. In an account, the days the app already had are safe. *(read in the software)*
5. **Five white digits, or three dots in a row.** This isn't an error code. Somebody on your Wi-Fi is opening the board's page on a new phone, or sending an update. Ask at home. **What to do:** If it is you, compare the digits with the ones on the board's page. If it isn't, don't press the button and don't read the digits to anybody. They go away by themselves, and your days come back. *(read in the software)*
6. **An orange X for a few seconds.** Connecting the phone was interrupted or took too long. **What to do:** Start again on the phone. *(read in the software)*
7. **A blue or red tick, or a red frame.** The board thinks somebody is holding the button. **What to do:** Unplug it now, and go to [A blue or red tick, or a red frame](#a-blue-or-red-tick-or-a-red-frame). *(tried on a simulated board)*

## The button

### The button does nothing

1. **The orange exclamation mark is showing.** The button counts nothing until the board knows the day. **What to do:** Go to [An orange exclamation mark](#an-orange-exclamation-mark). *(tried on a simulated board)*
2. **The lights were showing digits.** The first press only puts the code away. **What to do:** Press again to mark the day. *(read in the software)*
3. **The app counts the press, but the lights don't change.** The button is fine. The lights keep their last picture when no more data arrives, and stay dark after the next start. **What to do:** Go to [The lights stay dark](#the-lights-stay-dark), to the cause about the data. After a fall, a wire often slips out of a connector. *(worked out, not seen yet)*
4. **The light went off instead of on.** The day was already marked. A second press takes it away. **What to do:** Press once more. *(seen on a real board)*
5. **The lights don't work at all.** The four start lights don't show either. **What to do:** Go to [The lights stay dark](#the-lights-stay-dark) first. *(worked out, not seen yet)*
6. **The button stays in after a press.** After one press it sits lower than before, and about 5 seconds later one blue light shows. Unplug. D33 and GND go on beeping after you let go, until you press again. Then it is a button that locks ("latching"), and the board thinks that somebody is holding it. **What to do:** **Don't plug the board in while the button is in.** That can clear your days. You need a button that comes back up by itself ("momentary"), like [the one in the parts list](README.md#the-button). *(worked out, not seen yet)*
7. **A button wire is loose or on the wrong pin.** Unplug. D33 and GND on the ESP32 must beep together while you press, and only then. No beep: something between the button and the board is open. **What to do:** Wires 8 and 9 belong on **D33**, one in row **S** and one in row **G**. Which one goes where doesn't matter. On D32 or D25 beside it, or with one plug in row V instead of G or S, nothing happens or [the board restarts](#pressing-the-button-restarts-the-board). After moving a plug, 3V3 and GND must not beep, pressed or not. *(worked out, not seen yet)*
8. **The wires are on the wrong contacts of the button.** Unplug. The two contacts you use must beep only while you press. They are often marked C and NO. The ones marked **+ and −**, or with a small lamp, are for a light in the button. **What to do:** Move the wires to the two contacts that do. No single thin wire may stick out and touch the other screw. *(worked out, not seen yet)*

### Pressing the button restarts the board

Your days go out, and the four start lights come back. **Don't press it again while the board has power.** Each press probably makes a short circuit. Take the supply and USB out.

1. **One button wire is in row V instead of row S.** Without power, pressing is safe. Hold the button down and measure: the ESP32's 3V3 and GND must **never** beep together, pressed or not. **What to do:** Wire 8 goes on D33 in row **S**, wire 9 on D33 in row **G**, or the other way round. Row V has 3.3 V, and with the other wire in row G the button joins the two. Measure again before the power comes back. *(worked out, not seen yet)*

### A blue or red tick, or a red frame

The board thinks the button was held while the power came on. **Unplug it while you still see the sign, and don't press the button.** That changes nothing. If the button is let go after 10 seconds or more, your habit, days, settings and Wi-Fi are cleared.

| After 5 seconds | After 10 seconds | After 15 seconds |
|---|---|---|
| <img src="images/lights/tick-blue.svg" width="233" alt="The tick with all four lights blue"> | <img src="images/lights/tick-red.svg" width="233" alt="The tick with all four lights red"> | <img src="images/lights/frame.svg" width="233" alt="A red frame around the whole board"> |

1. **Somebody did hold it.** Plug it in again with your hands off the button. Nothing comes before the four start lights. **What to do:** Read [what the times mean](README.md#do-not-hold-the-button-while-you-plug-it-in). *(tried on a simulated board)*
2. **It comes every time, with nobody at the button: the wires are on the wrong contact.** Unplug. D33 and GND on the ESP32 beep **without** a press and stop while you press. After about 45 seconds the board gives up waiting and starts, and then opens its own Wi-Fi by itself. **Don't press the button in that time:** for the board, that is letting go, and it would clear your days. **What to do:** The wires sit on C and **NC**. Move the one on NC to **NO**. No letters? Find the two screws that beep only while you press. *(tried on a simulated board)*
3. **The two button wires touch each other, or the button is stuck.** Unplug. D33 and GND beep all the time, pressed or not. **What to do:** Take both plugs off D33. If the beep between the plugs stops when you loosen one screw of the button, a thin wire of one side was touching the other. If the button doesn't come back up, its nut is too tight or its hole too narrow. *(tried on a simulated board)*

## The computer and the setup page

### The computer doesn't find the board

The small window of the browser has no line for your board. The 5 V supply is out of the wall while you try. **Is this a new build?** Then do [the checks before the first power](README.md#check-everything-before-the-first-power) first, and leave plugs 5, 6 and 7 off.

1. **The USB cable only charges.** The small light on the ESP32 is on, but no new line shows up when you plug it in. **What to do:** Try another cable, one that also moves files between a phone and a computer. This is a very common reason. *(worked out, not seen yet)*
2. **The cable has USB-C on both ends.** No light on the ESP32 at all. That doesn't mean that it is broken. Some boards leave out two tiny parts that such a cable needs before it gives power. **What to do:** Use a cable with the wide, flat plug on the computer's side. Shops call it USB-A. The other end must fit the ESP32. Your computer has only small USB-C sockets? Put an adapter between them. *(from [this page](https://learn.adafruit.com/resistor-fixer-case))*
3. **The cable is in the wrong socket.** The light is on, but no line shows up with any cable. The cable must go into the ESP32's own socket, on the small board with the metal box, and not into the one on the bigger expansion board. **What to do:** Take it out and move it. *(read in the software)*
4. **The line has another name than you expect.** Unplug the board and watch the list. The line that goes away is your board. **What to do:** Plug it in again and pick that line. [What the window looks like](README.md#choose-your-board-in-the-small-window). *(read in the software)*
5. **Windows has no driver for it.** The Device Manager shows an unknown device, or one with a yellow sign, when you plug it in. **What to do:** Install the [CH340 driver](https://www.wch-ic.com/downloads/CH341SER_EXE.html) for the ESP32 in the parts list, and plug it in again. For a board with a CP2102 chip, get the driver from Silicon Labs. *(from [this page](https://www.wch-ic.com/downloads/CH341SER_EXE.html))*
6. **On Linux, the line shows up and goes away again: a program for braille displays takes it.** Open a terminal and type `ps -C brltty`. If a line that ends in `brltty` shows up under the headings, that is it. **What to do:** **Only if nobody needs a braille display on this computer:** type `sudo apt remove brltty`. It asks for your password, which stays invisible while you type. Then plug the board in again. `sudo apt install brltty` brings the program back. *(from [this page](https://support.arduino.cc/hc/en-us/articles/29350073597468-Resolve-BRLTTY-conflict-on-Linux))*
7. **The browser can't reach USB.** The page says so. Safari, iPhones and iPads can't. **What to do:** Use Chrome or Edge on a computer. *(read in the software)*
8. **The ESP32 is broken.** Two cables that work with other things, two USB ports and a second computer don't find it either. **What to do:** You need a new ESP32. Before it goes in, do [every check before the first power](README.md#check-everything-before-the-first-power), because a wiring mistake would destroy the new one too. *(worked out, not seen yet)*

### The setup page stops with a message

Nothing on the board is lost by trying again, unless you choose to erase it.

1. **"The USB port did not open"** Another program or tab is using the board, such as Arduino IDE. **What to do:** Close it, also when it only shows text from the board. Unplug the board and plug it in again. On Linux you may also have to join the group `dialout` (`uucp` on Arch) and sign in to the computer again. *(read in the software)*
2. **"The board did not let us in"** The ESP32 didn't switch to its loading mode by itself. **What to do:** Hold the tiny **BOOT** button on the ESP32, click **Try again**, and let go when the page moves on. *(from [this page](https://docs.espressif.com/projects/esptool/en/latest/esp32/advanced-topics/boot-mode-selection.html))*
3. **"This board is not supported"** The metal box must say ESP32, without S2, S3, C3 or C6, and it needs 4 MB of memory. **What to do:** Get a classic ESP32, such as the one in the parts list. *(read in the software)*
4. **"We could not read the board", "Writing the firmware failed" or "The connection is unreliable"** Something disturbs the connection: a long or bad cable, a hub, or a plug on the pins **RX0** or **TX0**, which USB uses too. **What to do:** Use a short cable in the computer's own port. Unplug, and check that nothing sits on RX0 and TX0: they are right beside D21 and D22, where the clock belongs. Trying again is safe. *(worked out, not seen yet)*
5. **"The board did not answer"** The software is on it, but it doesn't talk to the page. **What to do:** Unplug USB, wait a few seconds, plug it in and try again. Still silent: another cable, then install again. *(read in the software)*
6. **"This board belongs to another account"** Somebody set it up before, or you used another email. **What to do:** Click **Use another email** and sign in with the one it was set up with. If it was somebody else's, [they can remove it in the app](README.md#good-to-know), or you choose **Start fresh**, which erases it. *(read in the software)*
7. **"This board's storage is damaged"** The board can't read its own memory. **What to do:** Start over and choose to erase the board. *(read in the software)*
8. **"The board found no clock chip"** Is the clock not wired yet? Then this is fine. **What to do:** Unplug USB, and check wires 10 to 13 as in [An orange exclamation mark](#an-orange-exclamation-mark). *(tried on a simulated board)*
9. **"New boards are paused" or "have to wait"** This comes from our server, not from your board. **What to do:** Try again another day. Until then, the board works [without an account](https://justadd.one/setup/). *(read in the software)*
10. **The sign-in code doesn't come, or is refused.** Look in the spam folder, and check the spelling of the address. Only the newest code works. **What to do:** Wait a minute and send a new one. Don't ask for several at once. *(read in the software)*

## Wi-Fi, the app and the board's page

### The board can't get on my Wi-Fi, or I have a new router

1. **Your network isn't in the list.** The board sees only **2.4 GHz** networks, not 5 or 6 GHz. **What to do:** Turn on 2.4 GHz in the router, or move the board closer. A hidden network isn't listed either: choose **Other network** and type its name. *(read in the software)*
2. **The password is wrong.** The page says that the router refused the password, and the light in the middle turns red for a second. The board tries three times first, so this takes at least half a minute. **What to do:** Type it again. Capital letters count, and phones like to add a space at the end. *(read in the software)*
3. **The network isn't found.** The page says so, and the blue light keeps pulsing. The name has to match exactly. **What to do:** Pick the name from the list instead of typing it. Bring the board closer to the router for the setup. *(tried on a simulated board)*
4. **The network asks for more than a password.** Hotels, offices and schools often have a sign-in page or a user name. **What to do:** The board can't do that. Use a home network, or the board without Wi-Fi. *(read in the software)*
5. **You have a new router or a new password.** The board worked before. It keeps counting your days. **What to do:** Give it the new one: [in an account](README.md#in-an-account-use-the-app), or [without one](README.md#add-or-change-the-home-wi-fi). *(read in the software)*

### The board isn't in the app, or it says Offline

1. **You are signed in with another email.** An app without any board, although the setup went well. **What to do:** Sign out, and use the same email as on the setup page. To have it under the other email, remove it in the app and set it up again [over USB](README.md#if-you-ever-need-usb-again). That starts it with an empty board. *(read in the software)*
2. **The setup isn't finished.** The app shows a board only once its habit has a name. **What to do:** Open the [setup page](https://app.justadd.one/setup/) again and sign in. It offers to finish. *(read in the software)*
3. **You set the board up without an account.** Then it has a page of its own and is never in the app. The app doesn't search for boards nearby, so Bluetooth or a new install change nothing. **What to do:** Use its page, or add the board to an account: take the 5 V supply out of the wall, open the case and connect [USB](README.md#if-you-ever-need-usb-again). Don't choose to erase it, and your days stay. *(read in the software)*
4. **The board has no power or no Wi-Fi.** Look at the board. Dark: do the [ten-second test](#start-with-this-ten-second-test). An amber sign beside the orange mark: it isn't on your Wi-Fi. **What to do:** Unplug the board for ten seconds and plug it in again, hands off the button. Then give it two minutes. Still offline, but other things in the house are online: go to [The board can't get on my Wi-Fi, or I have a new router](#the-board-cant-get-on-my-wi-fi-or-i-have-a-new-router). *(worked out, not seen yet)*

### The board's own page doesn't open

This is for a board without an account, and for changing the clock or Wi-Fi with the button.

1. **You are on the board's own Wi-Fi, and nothing opens.** Is the phone still on the Wi-Fi that starts with `AddOne-`? Phones like to leave a Wi-Fi without internet. **What to do:** Type `http://192.168.4.1`, with `http://` and not `https://`. Turn off mobile data and any VPN. If that Wi-Fi is gone, hold the button for 5 seconds again. *(seen on a real board)*
2. **You are on your home Wi-Fi, and the board's address doesn't open.** The page comes from the board, not from our website. Phone and board must be on the same Wi-Fi, and **neither of them on a guest network**, because that keeps devices apart. Some Android phones can't open names that end in `.local`. **What to do:** Turn off mobile data and any VPN, type `http://` in front, and use [the address with numbers](README.md#at-home-on-the-boards-page). It can change when the router restarts. Is the board on the guest network? [Give it the normal one](README.md#add-or-change-the-home-wi-fi). *(read in the software)*
3. **The page asks for the code again.** That is normal in a new browser, or after its data was deleted. **What to do:** Press **Show the code**, and type the digits from the lights. *(read in the software)*
4. **No code shows after several wrong ones.** The page says how long to wait. **What to do:** If it says there were too many tries, hold the button for 5 seconds, then hold it again to go back, and try again. *(read in the software)*

### My days are gone

1. **The orange mark or digits cover them: nothing is lost.** The days come back when the sign goes away. **What to do:** Find it under [An orange exclamation mark](#an-orange-exclamation-mark) or [Numbers, or blue, green or red lights in the middle](#numbers-or-blue-green-or-red-lights-in-the-middle). *(tried on a simulated board)*
2. **Only the oldest column went dark: nothing is broken.** It is one column at the right edge. Does another week go every Monday, long before that? Or is more missing? Then go to [Some lights stay dark](#some-lights-stay-dark): your days are safe. The board shows 21 weeks in Goal mode, or 168 days in Simple mode. Then the oldest ones make room. *(read in the software)*
3. **The board was cleared.** It shows five lights, with blue in the middle, and they stay for more than 5 minutes. Somebody held the button [while it got power](README.md#do-not-hold-the-button-while-you-plug-it-in), for 10 seconds or longer. If your days come back within 5 minutes, only its own Wi-Fi was open. **What to do:** **In an account**, take the 5 V supply out of the wall, open the case, and connect it to the setup page [over USB](README.md#if-you-ever-need-usb-again) with the same email. Leave all plugs on, and **don't choose to erase it or Start fresh**. It then gets the days back that the app already had. Without an account they are gone. *(read in the software)*
4. **Somebody chose Start new habit.** The habit has another name or an empty board in the app too. **What to do:** The board is fine, and it counts the new habit from that day on. *(read in the software)*

### An update doesn't stay on the board

1. **The power went off too soon.** The app said that it is installed, and later the old version is back. The board tries a new version first and keeps the old one as a spare. If the power goes off in the first minutes, it takes the spare. **What to do:** Install it again, and leave the power on for ten minutes. Your days stay. If the old one comes back although the power stayed on, keep using it, and tell us in [Discussions](../../../discussions) which version it was. *(tried on a simulated board)*
2. **The board refuses a file on its own Wi-Fi page.** It takes only a newer version than its own, and only if it has no account. **What to do:** Use `firmware.bin` from the newest [release](../../../releases). A board in an account gets its updates in the app. *(read in the software)*
3. **The page on the phone doesn't let you choose a file.** You are in the small window that opened by itself. **What to do:** Open `http://192.168.4.1` in Safari or Chrome instead. *(read in the software)*
4. **It runs software you changed.** Its version, shown in the app or on the board's page, has `-mine` in it. Then it refuses our updates, so that yours stays. **What to do:** Go back to ours over USB, on the [setup page](https://app.justadd.one/setup/). *(read in the software)*

### The wrong day or time

1. **The time zone is another one.** It is wrong only in the evening or in the morning. You moved, or the setup was done on a computer with another time zone. **What to do:** Change it in the app. Without an account, save once from a phone that has the right time. *(read in the software)*
2. **A press after midnight counts for the new day, or for the old one.** **A new day starts at** decides that. **What to do:** Set it to 03:00, and late hours count for the evening before. *(read in the software)*
3. **The clock is off.** You use the board without Wi-Fi. **What to do:** [Set the clock](README.md#change-the-habit-or-set-the-clock). On Wi-Fi it corrects itself. *(read in the software)*

## While you build

### A check with the multimeter is wrong

Leave the power off until it is right. Touch the two tips together first: if that doesn't beep, it is the multimeter. A steady beep counts, a short chirp doesn't. [Where the tips go](README.md#where-to-put-the-tips).

1. **5V and GND beep together, and nothing is connected to the panel.** The fault is in the panel, most likely at the cut edge, where copper touches copper. **What to do:** Look at the edge under a bright light for a thin bit of copper that bends over to its neighbour. Trim it off with small sharp scissors, and measure again. Then tape both sides with polyimide tape. **Does it beep only since the tape is on?** Then the tape is metal, such as aluminium tape. Take it off. If it still beeps, don't use the panel. *(worked out, not seen yet)*
2. **5V and GND beep together only once the wires are in.** Take the wires out of A, B, C and D one after another until the beep stops. **What to do:** Look at the last one you took out: a thin wire that sticks out, bare metal that touches, or a wire in the wrong connector. *(worked out, not seen yet)*
3. **The pin for 5V, or the panel's 5V, beeps with 3V3 instead of VIN.** The red plug (wire 6) is one or two pins away from where it belongs. The same row has 5V and 3.3V pins. **What to do:** Pull plugs 6 and 7 off. Find the 5V pin nearest D13: it beeps with VIN and not with 3V3. Cover the other three. On a new build, plugs 6 and 7 stay off until [First power-on](README.md#first-power-on) tells you to put them on. **If it already had power like this, the ESP32 may be broken.** [How to find the pin](README.md#prepare-the-wires). *(worked out, not seen yet)*
4. **The panel's 5V beeps with GND on the ESP32.** Wires 6 and 7 are swapped, or 5V and GND touch somewhere. **What to do:** Go by the names printed on the panel, not by the colours of the wires. Swap them and do the whole check again. **If it already had power like this, the ESP32 may be broken.** *(worked out, not seen yet)*
5. **The clock's VCC beeps with VIN instead of 3V3.** The yellow jumper on the expansion board is on 5V. **What to do:** It is the small plastic cap that joins two pins. Put it on **3V3**, and measure again. 5 V can damage the ESP32 and the clock's battery. **If the board already had power like this**, look at the clock's battery before you go on: swollen or warm, go to [Something is hot, smells, smokes or whistles](#something-is-hot-smells-smokes-or-whistles). *(worked out, not seen yet)*
6. **The voltage has a minus in front.** The red tip is on the minus wire. **What to do:** Swap the tips. Then mark the wire that is really +, whatever its colour. *(worked out, not seen yet)*
7. **The supply doesn't read 4.75 to 5.25 V.** 9 or 12 V: it is the wrong supply, and it would destroy the board. 0 V: the dial is not on DC volts, the plug isn't all the way in, or the supply is broken. **What to do:** Use [a 5 V supply](README.md#the-power-supply). *(worked out, not seen yet)*
8. **A wire doesn't beep from end to end.** The tip may sit on glue or plastic. Scrape the dot clean and try again. **What to do:** Still nothing: the wire isn't all the way in its connector, or the plug is badly crimped. Make it again and pull. *(worked out, not seen yet)*

### The parts don't fit together, or come apart

1. **The panel doesn't lie flat in the light grid.** Look at the back of the grid. The 34 small channels along its two long edges must be open. In files from before 26 December 2026 they were closed, so the panel rocks a little and light leaks into the squares beside a lit one. **What to do:** Cut the thin walls away with flush cutters, as in [Which light grid?](README.md#which-light-grid), or print the grid again. Nobody has tried the cutting yet. *(worked out, not seen yet)*
2. **The tray doesn't snap in, or the halves don't close.** A wire or a connector is trapped. **What to do:** Move it. Don't press harder, because a pinched power wire can make a short circuit. *(worked out, not seen yet)*
3. **The four screws at the back don't catch.** They have to cross 40 mm of open space first, so this is hard for everybody. **What to do:** Lay the case on its face with something soft, about 5 mm thick, under the light grid, and start all four before you tighten one. [More tips](README.md#close-it). *(seen on a real board)*
4. **The screws spin and never get tight.** A nut is missing or not all the way in its slot. **What to do:** [Slide it in from the side](README.md#the-nuts-go-in-during-the-print). *(worked out, not seen yet)*
5. **The front keeps coming off, or the case is bent.** Lay the case on a flat table. If it rocks, or an edge isn't straight any more, it got too warm: on a sunny window sill, above a heater or in a car. PLA, the usual filament, starts to soften at about 50 to 60 °C. **What to do:** More glue doesn't help. Unplug it, and check that no wire is squeezed. Print the bent part again, best in PETG, and put the board in a cooler place. *(worked out, not seen yet)*
6. **The button doesn't go in, or its nut doesn't grip.** Compare the button with [the two cases](README.md#the-button). The wall is 10.4 mm thick in case A. **What to do:** Widen a drilled hole a little at a time. A button with a short thread needs case B. *(worked out, not seen yet)*

### Something is hot, smells, smokes or whistles

**The supply is out of the wall and USB is out of the computer.** Let everything cool down. Every check below is done without power, and it stays unplugged until you have found the cause.

1. **A joint is loose.** A connector is hot or has turned brown. Pull each wire: none may move. **What to do:** Cut the damaged end off and make the joint again with a new connector. [How to join the wires](README.md#joining-the-wires). Then do [every check before the first power](README.md#check-everything-before-the-first-power) again, before it is plugged in. *(worked out, not seen yet)*
2. **+ and − are swapped.** The wire you measured as + must be in connector A, together with the panel's 5V. **What to do:** Swap them back, but don't plug it in yet. The panel and the ESP32 may be damaged. Let somebody who knows electronics test them, or replace them. *(worked out, not seen yet)*
3. **There is a short circuit.** 5V and GND beep together. **What to do:** Go to [A check with the multimeter is wrong](#a-check-with-the-multimeter-is-wrong). *(worked out, not seen yet)*
4. **The supply is the wrong one.** The label must say 5 V. Above 3 A it needs a 3 A fuse in the red wire. **What to do:** Use [a supply that fits](README.md#the-power-supply). *(worked out, not seen yet)*
5. **The clock or the ESP32 gets hot.** One of them had 5 V on a 3.3 V pin. The clock's VCC must beep with 3V3 and not with VIN, and wire 6 must sit on the 5V pin. **What to do:** First find the wrong wire or jumper and put it right, because it would destroy a new part too. Then replace the hot part, and do [every check before the first power](README.md#check-everything-before-the-first-power) before the power comes back. If the battery of the clock is swollen or warm, don't touch it with bare hands, and take it to a place that collects batteries. *(worked out, not seen yet)*
6. **It only makes a thin, high whistle, and nothing is hot or smells.** Is it the supply? Parts in a supply can whistle while they work, often more with many lights on. That alone is not a danger, but it can also mean a badly made or failing one. **What to do:** Leave it unplugged if it is new, crackles, gets louder or gets hot, and use [another supply that fits](README.md#the-power-supply). *(from [this page](https://www.howtogeek.com/200466/why-do-some-ac-adapters-and-power-supplies-make-a-whining-noise/))*
7. **You found nothing.** Do [the whole list before the first power](README.md#check-everything-before-the-first-power) again, one line at a time. **What to do:** Still nothing? Don't use it. Ask somebody who knows electronics to look at it with you. *(worked out, not seen yet)*

## Still stuck?

Ask in [Discussions](../../../discussions), where other builders can see it. It is one person's project, so an answer can take a while, and nobody can promise one. These four things save the most time:

1. What the lights do in the [ten-second test](#start-with-this-ten-second-test), best with a short video
2. What you see, and since when: a new build, after an update, or a board that worked before
3. A photo of the wires on the expansion board, with the pin names readable
4. What you have already checked, and what the multimeter showed

Leave out your email, your Wi-Fi name, addresses of the board and QR codes. An AI agent can go through this list with you too, but it can't see your wires: the multimeter decides.
