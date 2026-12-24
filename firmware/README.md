# AddOne firmware

The software on the board: a classic ESP32 with 4 MB flash, written in C++ with Arduino and PlatformIO.

**You do not need this folder to build a board.** Install the ready-made firmware from [the setup page](https://app.justadd.one/setup/) or from a [release](../../../releases). Come here to change how the board behaves.

## Build it

Install [PlatformIO](https://platformio.org/install/cli) and Node 22, then run this from the top of the repository:

```sh
npm ci
(cd firmware && pio run -e addone-esp32dev-public)
```

`addone-esp32dev-public` is the build people install. It holds the public address of the AddOne server and no secrets. A board uses that server only after someone adds it to an account. Without an account it asks the internet only for the time, and only when it has a home Wi-Fi. To use your own server, see [Run your own](../Docs/SELF_HOSTING.md). The other environments in [platformio.ini](platformio.ini) are for the maintainers' own test and production servers and need settings that are not published.

**Before you plug USB into a finished board**, pull its 5 V supply out of the wall. The other plugs stay on. Don't run a finished board from a computer's USB port at full brightness.

## Put your build on a board

1. Give it a higher version number that carries `-mine`, such as `2.1.4-mine.1` (`ADDONE_FIRMWARE_VERSION` in `platformio.ini`, under `addone-esp32dev-public`). Then our updates over the internet never replace it. The setup page can still offer a newer AddOne version over USB: don't install it there if you want to keep yours.
2. Take the 5 V supply out of the wall first, then plug the board in and run this from the top of the repository:

   ```sh
   (cd firmware && pio run -e addone-esp32dev-public -t upload)
   ```

This keeps the habit, the days, the Wi-Fi and the account of a board that runs 2.0.0 or newer. It is the way for every board, also one in an account. Never flash one merged image over a board in use: it would wipe the board's identity and days.

**No USB?** A finished board without an account also takes `firmware/.pio/build/addone-esp32dev-public/firmware.bin` over [its own Wi-Fi](../hardware/README.md#update-the-firmware).

### Go back to the original

Take the 5 V supply out of the wall first, then plug the board in and upload the released version the same way. The days should stay, unless your version stored them differently.

```sh
git stash                # or commit your changes first
git checkout v2.1.3      # the newest one is under Releases
(cd firmware && pio run -e addone-esp32dev-public -t upload)
git checkout -           # back to your own code
git stash pop            # and your changes, if you put them away above
```

Nobody has tried this way back on a real board yet. The upload leaves the area with the days alone, but note your days down first if they matter to you.

### A setup page for other people's boards

This makes a single file that installs your build in Chrome or Edge, for people without PlatformIO. It is meant for new boards: it cannot tell whether a board is in an account, and may ask to erase one that is.

```sh
node tools/firmware-release/make-web-release.mjs \
  --build-dir firmware/.pio/build/addone-esp32dev-public \
  --boot-app0 ~/.platformio/packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin \
  --version 2.1.4-mine.1 --out web-release/2.1.4-mine.1
node tools/firmware-release/make-offline-setup.mjs \
  --firmware-dir web-release --version 2.1.4-mine.1 --out my-build
```

Then open `my-build/addone-setup.html`.

## Change it

[DEVELOPING.md](DEVELOPING.md) has the rest: which file does what, how to test on your computer, on a simulated board and on a real one, an example, and a prompt to start your coding agent with. [TESTED.md](TESTED.md) says what has run on a real board and what has not. [The core](../Docs/CORE.md) is the small part to keep if your board should keep working with the app.

## The rules it follows

- [What the product does](../Docs/AddOne_V1_Canonical_Spec.md)
- [Setup over USB and the board's own Wi-Fi](../Docs/AddOne_Device_AP_Provisioning_Contract.md)
- [Board and server](../Docs/AddOne_Device_Cloud_Contract.md)
- [Updates that cannot brick a board](OTA_SAFETY_CONTRACT.md)
