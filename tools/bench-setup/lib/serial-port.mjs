// A serial port with Node built-ins only (macOS / Linux): open the device
// node with fs (non-blocking), set it up with `stty` run on that same open
// file (stdin = our fd, so the settings hold while we keep it open), poll it
// for bytes. Good enough for line-based logs and JSON commands at 115200.
//
// Limits (no native module): no control of DTR/RTS (macOS raises both on
// open; on the usual ESP32 auto-reset circuit that does not reset the chip,
// but some adapters do reset it once), no break signal, ~10 ms read polling,
// no locking against another program holding the port.

import { spawnSync } from "node:child_process";
import { closeSync, constants, openSync, readdirSync, readSync, writeSync } from "node:fs";

export function listPorts() {
  return readdirSync("/dev")
    .filter((name) => name.startsWith("cu.") || name.startsWith("ttyUSB") || name.startsWith("ttyACM"))
    .filter((name) => !/Bluetooth|debug-console/i.test(name))
    .map((name) => `/dev/${name}`)
    // USB-serial bridges first (CP210x, CH34x, FTDI, native USB).
    .sort((a, b) => Number(!/usbserial|usbmodem|SLAB|wchusb|ttyUSB|ttyACM/i.test(a)) - Number(!/usbserial|usbmodem|SLAB|wchusb|ttyUSB|ttyACM/i.test(b)));
}

const STTY = ["raw", "-echo", "-echoe", "-echok", "-icanon", "-isig", "-iexten", "-ixon", "-ixoff", "-icrnl",
  "-opost", "cs8", "-cstopb", "-parenb", "clocal", "-hupcl", "-crtscts", "min", "0", "time", "0"];

export class SerialPort {
  constructor(device, baud = 115200) {
    this.device = device;
    this.fd = openSync(device, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK);
    const stty = spawnSync("stty", [String(baud), ...STTY], { stdio: [this.fd, "pipe", "pipe"] });
    if (stty.status !== 0) {
      closeSync(this.fd);
      throw new Error(`stty failed on ${device}: ${String(stty.stderr).trim()}`);
    }
    this.partial = "";
    this.listeners = new Set();
    this.buffer = Buffer.alloc(4096);
    this.timer = setInterval(() => this.poll(), 10);
  }

  poll() {
    for (;;) {
      let n = 0;
      try {
        n = readSync(this.fd, this.buffer, 0, this.buffer.length, null);
      } catch (error) {
        if (error.code === "EAGAIN" || error.code === "EWOULDBLOCK") return;
        this.close();
        for (const listener of this.listeners) listener(null, error);
        return;
      }
      if (n <= 0) return;
      const text = this.partial + this.buffer.subarray(0, n).toString("latin1");
      const lines = text.split("\n");
      this.partial = lines.pop();
      if (this.partial.length > 8192) {
        lines.push(this.partial);
        this.partial = "";
      }
      for (const raw of lines) {
        const line = raw.replace(/\r/g, "");
        for (const listener of this.listeners) listener(line);
      }
    }
  }

  // listener(line) per received line (without the line end).
  onLine(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  write(text) {
    const bytes = Buffer.from(text, "utf8");
    let offset = 0;
    const deadline = Date.now() + 2000;
    while (offset < bytes.length) {
      try {
        offset += writeSync(this.fd, bytes, offset, bytes.length - offset);
      } catch (error) {
        if ((error.code !== "EAGAIN" && error.code !== "EWOULDBLOCK") || Date.now() > deadline) throw error;
      }
    }
  }

  // The first line for which `match(line)` is truthy, or null after timeoutMs.
  waitFor(match, timeoutMs) {
    return new Promise((resolve) => {
      const off = this.onLine((line) => {
        if (line !== null && match(line)) {
          off();
          clearTimeout(timer);
          resolve(line);
        }
      });
      const timer = setTimeout(() => {
        off();
        resolve(null);
      }, timeoutMs);
    });
  }

  close() {
    if (this.fd === null) return;
    clearInterval(this.timer);
    try {
      closeSync(this.fd);
    } catch {
      // already gone (board unplugged)
    }
    this.fd = null;
  }
}
