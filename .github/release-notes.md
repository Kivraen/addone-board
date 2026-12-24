A habit tracker you build yourself: a grid of 168 lights, one button, and a light for every day you did your habit. It works with the AddOne app on iPhone and in a browser, or on its own without an account.

**New board:** open [the setup page](https://app.justadd.one/setup/) in Chrome or Edge on a computer. It installs the firmware, puts the board on your home Wi-Fi and adds it to your account. The [build guide](https://github.com/Kivraen/addone-board/blob/main/hardware/README.md) has everything before that: parts, print files and wiring.

**New since 2.1.3:**

- The board celebrates a check-in with a short animation, a bigger one when you reach the week's goal. In the app you can choose another one or none.
- If you like, it then shows a piece of art until the next day. You pick one in the app or draw your own.
- Better protection for your home Wi-Fi during setup and a Wi-Fi reset. Please update.
- Updates over the internet are signed, so a board takes only ours. Your own firmware still goes on over USB or the board's own Wi-Fi.
- A board that gets stuck restarts by itself, and an update that doesn't work out is taken back.

**Already have a board?** In the app, tap Install when the update is offered. Or open the setup page, connect the board over USB and choose to keep your days.

**Print files:** take them from [the newest version of the repository](https://github.com/Kivraen/addone-board/tree/main/hardware/print). The source ZIP of release 2.1.3 has an old light grid with closed channels.

**This is an early version.** Some parts were never tried on a real board. [What works and what doesn't](https://github.com/Kivraen/addone-board#what-works-and-what-doesnt) lists them.

**Before you plug USB into a board that is already wired**, unplug its 5 V supply. A board you are still building keeps the panel's three plugs (5V, GND and GPIO 5) off the expansion board until its first power-on. A finished board keeps all its plugs on. Don't run a finished board from a computer's USB port at full brightness.

| File | What it is for |
| --- | --- |
| `AddOne-VERSION-offline.zip` | A setup page without an account, and the firmware, for use without the internet. Start with READ-ME-FIRST.txt, and keep a copy |
| `firmware.bin` | Updates a finished board over its own Wi-Fi |
| `web-release-VERSION.zip` | Firmware files for people who host the setup page themselves |
| `SHA256SUMS` | Checksums, to see that a download is complete |
