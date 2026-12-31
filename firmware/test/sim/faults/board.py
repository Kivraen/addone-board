"""The simulated board: QEMU, its serial port and its power switch."""

import binascii
import json
import os
import re
import shutil
import socket
import subprocess
import threading
import time


class Board:
    def __init__(self, qemu, flash, folder):
        self.qemu = qemu
        self.folder = folder
        self.flash = os.path.join(folder, "flash.bin")
        shutil.copy(flash, self.flash)
        self.log = []  # (time, line)
        self.process = None

    def power_on(self):
        uart, monitor = (os.path.join(self.folder, name) for name in ("uart", "mon"))
        for path in (uart, monitor):
            if os.path.exists(path):
                os.unlink(path)
        self.process = subprocess.Popen(
            [self.qemu, "-display", "none", "-machine", "esp32", "-m", "4",
             "-drive", f"file={self.flash},if=mtd,format=raw",
             "-serial", f"unix:{uart},server=on,wait=on", "-monitor", f"unix:{monitor},server=on,wait=off",
             "-global", "driver=timer.esp32.timg,property=wdt_disable,value=true",
             "-nic", "user,model=open_eth,net=192.168.0.0/16,host=192.168.0.2,dns=192.168.0.3,dhcpstart=192.168.0.15"],
            stdout=open(os.path.join(self.folder, "qemu.log"), "ab"), stderr=subprocess.STDOUT)
        self.port = self._connect(uart)
        self.monitor = self._connect(monitor)
        threading.Thread(target=self._read, args=(self.port,), daemon=True).start()

    @staticmethod
    def _connect(path):
        for _ in range(200):
            try:
                sock = socket.socket(socket.AF_UNIX)
                sock.connect(path)
                return sock
            except OSError:
                time.sleep(0.05)
        raise RuntimeError(f"no simulator at {path}")

    def _read(self, port):
        rest = b""
        while True:
            try:
                data = port.recv(4096)
            except OSError:
                return
            if not data:
                return
            *lines, rest = (rest + data).split(b"\n")
            for line in lines:
                text = line.decode("latin1").rstrip("\r")
                if text:
                    self.log.append((time.time(), text))

    def power_off(self):
        self.process.kill()
        self.process.wait()

    # A restart leaves the simulator's serial port stuck (README.md); this is
    # the reset button.
    def reset(self):
        self.monitor.sendall(b"system_reset\n")

    def send(self, message):
        self.port.sendall(json.dumps(message, separators=(",", ":")).encode() + b"\n")

    def setup(self, command, **fields):
        text = json.dumps({"cmd": command, "id": "1", **fields}, separators=(",", ":"))[:-1].encode()
        tx = b',"tx":{"len":%d,"crc32":"%08x"}}\n' % (len(text), binascii.crc32(text))
        self.port.sendall(text + tx)

    def press(self):
        self.send({"bench": "press", "ms": 400})

    def lit(self):
        """How many lights are on."""
        # The other task's log can come in the middle of the line: then ask again.
        for _ in range(5):
            mark = len(self.log)
            self.send({"bench": "lights"})
            found = re.search(r'"rgb":"([0-9a-f]{1008})"', self.wait(r'"bench":"lights"', 10, mark))
            if found:
                break
        rgb = found.group(1)
        return [rgb[i : i + 6] for i in range(0, len(rgb), 6)]

    def wait(self, pattern, seconds, start=0):
        """The first line from `start` on that matches."""
        end = time.time() + seconds
        while True:
            for _, line in self.log[start:]:
                if re.search(pattern, line):
                    return line
            if time.time() > end:
                raise AssertionError(f"no line like {pattern!r} within {seconds} s")
            time.sleep(0.1)
