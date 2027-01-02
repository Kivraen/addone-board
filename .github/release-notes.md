A habit tracker you build yourself: a grid of 168 lights, one button, and a light for every day you did your habit. It works with the AddOne app on iPhone and in a browser, or on its own without an account.

**New board:** open [the setup page](https://app.justadd.one/setup/) in Chrome or Edge on a computer. It installs the firmware, puts the board on your home Wi-Fi and adds it to your account. The [build guide](https://github.com/Kivraen/addone-board/blob/main/hardware/README.md) has everything before that: parts, print files and wiring.

AddOne is a personal project, shared as it is and without any warranty. You build and use it at your own risk, and as far as the law allows, the maker is not liable for any injury, damage or loss.

**New since 2.3.0:**

- Six new celebrations after a check-in: a wave through your days, a fuse that throws sparks and rockets, a mirror ball, a flight past the stars, a weightlifter, and a counter with the number of all your days. On Automatic the board picks one at random, never the same two days in a row. The old rev counter and the fire are gone.
- A board that is on your Wi-Fi but gets no answer to its calls joins it again after 5 minutes instead of 20.
- Colors stay right on a dim board. At low brightness a fading light has only a few steps, and a friend's orange nudge could blink red and yellow. The board now keeps each color together at every brightness, in nudges, cheers, celebrations and art.
- An update waits for a celebration or a cheer to end, instead of being put off to another day.
- The board changes softly, light by light, between its pictures: to art and back, after a cheer or a celebration, and when you change a color in the app. A press of the button is still answered at once.

**New since 2.2.3:**

- The board can take a nudge from a friend: today's light pulses in the friend's color until you press the button or the board's next day starts. The first press only stops it, the next one records your day. Friends who follow each other can send one from version 2.9.0 of the iPhone app.
- Cheers play at once, in about 3 seconds instead of 10, and the board no longer turns dark for a moment after them.
- For 1.5 seconds after a cheer a press changes nothing, so a late one doesn't take back your day.
- A press lights up your friends' boards after 2 seconds instead of 5, and two friends at once are both shown.

**New since 2.2.1:**

- An update from the internet stays only if the board can still reach our server afterwards. If it can't, the old version comes back by itself, with your days.
- Updates can install by themselves. If you'd rather decide each time, turn off Automatic updates in the app, in the board's settings under Firmware.
- A board that is on your Wi-Fi but gets no answer joins it again by itself.
- Days are safer when the plug is pulled in the middle of a change, or when the clock chip or a time server gets it wrong.
- A new board plays a 6-second start animation in which all 168 lights shine together, so you can see that each one works. It stops for good once a day is marked.

**This version is new.** 2.4.2 runs on real boards in daily use since 1 January 2027, which kept their days. An empty board has not been set up with it yet. [What was tested and what was not](https://github.com/Kivraen/addone-board/blob/main/firmware/TESTED.md)

**The files below are built by GitHub and not signed.** Install them yourself, as the guide describes. Updates over the internet use our own signed file, from the same source.

**Already have a board?** With an account it can get this update over the internet, by itself or with a tap on Install in the app. Or open the setup page, connect the board over USB and choose to keep your days.

**Print files:** take them from [the newest version of the repository](https://github.com/Kivraen/addone-board/tree/main/hardware/print). The source ZIP of release 2.1.3 has an old light grid with closed channels.

**This is an early version.** Some parts were never tried on a real board. [What works and what doesn't](https://github.com/Kivraen/addone-board#what-works-and-what-doesnt) lists them.

**Before you plug USB into a board that is already wired**, unplug its 5 V supply. A board you are still building keeps the panel's three plugs (5V, GND and GPIO 5) off the expansion board until its first power-on. A finished board keeps all its plugs on. Don't run a finished board from a computer's USB port at full brightness.

| File | What it is for |
| --- | --- |
| `AddOne-VERSION-offline.zip` | A setup page without an account, and the firmware, for use without the internet. Start with READ-ME-FIRST.txt, and keep a copy. Nobody has installed a board with this version of the page yet |
| `firmware.bin` | Updates a finished board over its own Wi-Fi |
| `web-release-VERSION.zip` | Firmware files for people who host the setup page themselves |
| `SHA256SUMS` | Checksums, to see that a download is complete |
