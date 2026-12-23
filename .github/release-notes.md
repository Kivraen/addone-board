The first version you can build yourself. A grid of 168 lights, one button, and a light for every day you did your habit. It works with the AddOne app on iPhone and in a browser, or on its own without an account.

**New board:** open [the setup page](https://app.justadd.one/setup/) in Chrome or Edge on a computer. It installs the firmware, puts the board on your home Wi-Fi and adds it to your account. The [build guide](https://github.com/Kivraen/addone-board/blob/main/hardware/README.md) has everything before that: parts, print files and wiring.

**This is an early version.** Some parts were never tried on a real board. [What works and what doesn't](https://github.com/Kivraen/addone-board#what-works-and-what-doesnt) lists them.

**Before you plug USB into a board that is already wired**, unplug its 5 V supply and take the 5V and GPIO 5 plugs off the expansion board.

| File | What it is for |
| --- | --- |
| `AddOne-VERSION-offline.zip` | A setup page without an account, and the firmware, for use without the internet. Start with READ-ME-FIRST.txt, and keep a copy |
| `firmware.bin` | Updates a finished board over its own Wi-Fi |
| `web-release-VERSION.zip` | Firmware files for people who host the setup page themselves |
| `SHA256SUMS` | Checksums, to see that a download is complete |
