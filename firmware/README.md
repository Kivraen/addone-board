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

To put your build on a board, make a release folder and the single-file setup page, then open `addone-setup.html` in Chrome or Edge:

```sh
node tools/firmware-release/make-web-release.mjs \
  --build-dir firmware/.pio/build/addone-esp32dev-public \
  --boot-app0 ~/.platformio/packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin \
  --version 2.1.3 --out web-release/2.1.3
node tools/firmware-release/make-offline-setup.mjs \
  --firmware-dir web-release --version 2.1.3 --out my-build
```

Give your own version a higher number that carries `-mine`, such as `2.1.4-mine.1`, in `platformio.ini`, and pass the same here. Then our updates never replace it, and a board without an account takes it over its own Wi-Fi. A board in an account needs USB for it. Never flash one merged image over a board in use: it would wipe the board's identity and days.

## Change it

[DEVELOPING.md](DEVELOPING.md) has the rest: which file does what, how to test on your computer, on a simulated board and on a real one, an example, and a prompt to start your coding agent with. [TESTED.md](TESTED.md) says what has run on a real board and what has not. [The core](../Docs/CORE.md) is the small part to keep if your board should keep working with the app.

## The rules it follows

- [What the product does](../Docs/AddOne_V1_Canonical_Spec.md)
- [Setup over USB and the board's own Wi-Fi](../Docs/AddOne_Device_AP_Provisioning_Contract.md)
- [Board and server](../Docs/AddOne_Device_Cloud_Contract.md)
- [Updates that cannot brick a board](OTA_SAFETY_CONTRACT.md)
