A habit tracker you build yourself: a grid of 168 lights, one button, and a light for every day you did your habit. It works with the AddOne app on iPhone and in a browser, or on its own without an account.

**New board:** open [the setup page](https://app.justadd.one/setup/) in Chrome or Edge on a computer. It installs the firmware, puts the board on your home Wi-Fi and adds it to your account. The [build guide](https://github.com/Kivraen/addone-board/blob/main/hardware/README.md) has everything before that: parts, print files and wiring.

**New since 2.0.0:**

- The secure connection to the server no longer restarts the board, and updates over the internet should no longer get stuck. Not seen yet on a real board: an update from 2.1.3 to a later version.
- A failed try to join the Wi-Fi is repeated within seconds, and the middle light turns green when the board has joined.
- Twelve new animations for when a friend marks a day.

**Already on 2.0.0?** Open the setup page, connect the board over USB and choose to keep your days.

**This is an early version.** Some parts were never tried on a real board. [What works and what doesn't](https://github.com/Kivraen/addone-board#what-works-and-what-doesnt) lists them.

**Before you plug USB into a board that is already wired**, unplug its 5 V supply. A board you are still building keeps the panel's 5V and GPIO 5 plugs off until its first power-on. A finished board keeps all its plugs on. Don't run a finished board from a computer's USB port at full brightness.

| File | What it is for |
| --- | --- |
| `AddOne-VERSION-offline.zip` | A setup page without an account, and the firmware, for use without the internet. Start with READ-ME-FIRST.txt, and keep a copy |
| `firmware.bin` | Updates a finished board over its own Wi-Fi |
| `web-release-VERSION.zip` | Firmware files for people who host the setup page themselves |
| `SHA256SUMS` | Checksums, to see that a download is complete |
