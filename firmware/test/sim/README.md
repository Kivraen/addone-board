# The firmware on a simulated ESP32

Runs the real firmware in Espressif's QEMU fork, so that `tools/bench-setup/board-checks.mjs` can press its button, read its lights, use its Wi-Fi page and update it with no board on the desk.

What is real: the bootloader, both update slots, storage, the USB commands, the web server and every line of `src/`. What is not (`sim.h`, `sim.cpp`): Wi-Fi (both networks are one pretend network card), the lights (kept in memory), the button pin, the light sensor and the clock chip (none). So it says nothing about radio, power, wiring, timing of the lights, or free memory with the radio on. A pass here does not replace a pass on a board.

```sh
# QEMU: https://github.com/espressif/qemu/releases (qemu-xtensa-softmmu), needs libslirp (Debian, Ubuntu: `apt-get install libslirp0`)
cd firmware && pio run -e addone-esp32dev-sim
B=.pio/build/addone-esp32dev-sim
esptool.py --chip esp32 merge_bin --fill-flash-size 4MB -o sim.bin 0x1000 $B/bootloader.bin 0x8000 $B/partitions.bin 0xe000 boot_app0.bin 0x10000 $B/firmware.bin
qemu-system-xtensa -display none -machine esp32 -m 4 -drive file=sim.bin,if=mtd,format=raw \
  -serial unix:/tmp/uart,server=on,wait=on -monitor unix:/tmp/mon,server=on,wait=off \
  -global driver=timer.esp32.timg,property=wdt_disable,value=true \
  -nic user,model=open_eth,net=192.168.0.0/16,host=192.168.0.2,dns=192.168.0.3,dhcpstart=192.168.0.15,hostfwd=tcp:127.0.0.1:8041-192.168.4.1:80,hostfwd=udp:127.0.0.1:8053-192.168.4.1:53
node ../tools/bench-setup/board-checks.mjs --port /tmp/uart --host 127.0.0.1:8041 --dns 127.0.0.1:8053 --new newer.bin --crash crash.bin
```

`boot_app0.bin` is in the Arduino core, `tools/partitions/`. The `--new` and `--crash` files must be simulator builds too, with a higher `ADDONE_FIRMWARE_VERSION` (and `-D ADDONE_BENCH_CRASH=1`).

The home network part: add `hostfwd=tcp:127.0.0.1:8050-192.168.50.23:80`, and run with `--wifi SimHome --home 127.0.0.1:8050` and `WIFI_PASSWORD=anything`. A network whose name starts with "Bad" never joins.

Known limit: after a crash the simulator keeps a serial interrupt raised that the chip itself reports as clear, and the restarted firmware hangs in `Serial.begin`. The rollback has happened by then. Send `system_reset` to the monitor, then run the other checks with `--only`.
