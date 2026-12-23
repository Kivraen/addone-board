// The flashing tool for real boards: esptool-js 0.7.1 (Espressif, Apache-2.0,
// web/setup/vendor/esptool-js), design 4.2-4.4, behind the adapter's
// `OpenLoader` seam (lib/setup/adapters/usb.ts).
//
// The esptool module is passed in, so this file runs in Node tests against a
// fake. flasher-browser.ts loads the vendored bundle on the page.
//
// One loader session:
//   - The adapter has closed its text session, so the port arrives closed.
//     esptool-js's Transport opens it at 115200 and owns it until
//     resetAndClose(), which pulses EN, closes the port and leaves it closed
//     for the adapter to reopen at 115200. A failed open closes it too.
//   - Classic reset into the ROM bootloader (esptool-js default for a USB-UART
//     bridge), stub, then 460800 baud. When esptool-js drops back to 115200
//     itself, or a read or write fails, every later session on this page
//     stays at 115200.
//   - Only a classic ESP32 with an identified flash of at least 4 MB, with the
//     flasher stub running, goes on. Without the stub esptool-js erases in
//     16 KB blocks, which would reach into storage.
//   - Reads come back exact or fail: length checked, then the stub's MD5 of the
//     same range compared with ours. A pulled cable fails the call at once.
//   - Writes: the parts given, at their offsets, with the explicit flash
//     settings, compressed, each checked by MD5. Never a merged image, never a
//     byte in storage (0x9000-0xE000). Erase-all only through eraseFlash().
//     The bootloader's header must already carry those settings: esptool-js
//     0.7.1 would rewrite it without fixing the image's appended SHA-256.
//
// Nothing is logged: esptool-js gets a silent terminal and a silent trace, and
// its error text never reaches the page (every failure becomes a UsbError
// with plain words).
//
// Not proven on a real board yet: bench checks B1, B2, B9-B12.

import { STORAGE_END, STORAGE_START } from "../../../lib/setup/firmware-plan";
import { UsbError } from "../../../lib/setup/adapters/usb";
import type { EspLoader, FlashSettings, OpenLoader, SerialPortLike, UsbFaultCode } from "../../../lib/setup/adapters/usb";
import { md5Hex } from "./md5";

// --- The part of esptool-js 0.7.1 this file uses ------------------------------------------
// tests/setup-esptool-vendor.test.mjs checks these names against the bundle.

interface EsptoolTerminal {
  clean(): void;
  write(data: string): void;
  writeLine(data: string): void;
}

export interface EsptoolTransport {
  disconnect(): Promise<void>;
  // One SLIP frame from the board, or a rejection after the timeout.
  read(timeoutMs: number): Promise<Uint8Array>;
  setDeviceLostCallback(callback: (() => void) | null): void;
  setDTR(state: boolean): Promise<void>;
  setRTS(state: boolean): Promise<void>;
  // Writes to console.log even with tracing off (webserial.js trace()).
  trace(message: string): void;
  updateDevice(device: SerialPortLike): void;
}

export interface EsptoolWriteOptions {
  calculateMD5Hash: (image: Uint8Array) => string;
  compress: boolean;
  eraseAll: boolean;
  fileArray: { address: number; data: Uint8Array }[];
  flashFreq: string;
  flashMode: string;
  flashSize: string;
  reportProgress: (fileIndex: number, written: number, total: number) => void;
}

export interface EsptoolLoader {
  // The speed in use: esptool-js sets it back to romBaudrate when it falls back.
  baudrate: number;
  chip: { CHIP_NAME: string; readMac(loader: EsptoolLoader): Promise<string> } | undefined;
  detectFlashSize(): Promise<string | undefined>;
  eraseFlash(): Promise<unknown>;
  flashMd5sum(addr: number, size: number): Promise<string>;
  // Per-packet wait in readFlash (100 s by default).
  FLASH_READ_TIMEOUT: number;
  IS_STUB: boolean;
  main(mode?: "default_reset"): Promise<string>;
  readFlash(addr: number, size: number): Promise<Uint8Array>;
  writeFlash(options: EsptoolWriteOptions): Promise<void>;
}

export interface EsptoolModule {
  ESPLoader: new (options: {
    baudrate: number;
    debugLogging: boolean;
    enableTracing: boolean;
    romBaudrate: number;
    terminal: EsptoolTerminal;
    transport: EsptoolTransport;
  }) => EsptoolLoader;
  Transport: new (device: SerialPortLike, tracing?: boolean) => EsptoolTransport;
  UnexpectedChipIdError: abstract new (...args: never[]) => Error;
  UnexpectedChipMagicError: abstract new (...args: never[]) => Error;
}

// --- Settings -----------------------------------------------------------------------------

export const ROM_BAUD = 115_200;
// esptool's own default. CP210x and CH340 bridges handle it; see the baud
// rule in the top comment.
export const FLASH_BAUD = 460_800;
const SECTOR = 0x1000;
const BOOTLOADER_OFFSET = 0x1000;
const MIN_FLASH_BYTES = 4 * 1024 * 1024;
// A 4 KB packet takes about 0.36 s at 115200.
const READ_TIMEOUT_MS = 5_000;
// Bounds the wait for esptool-js to release the port (a stuck stream lock).
const RELEASE_TIMEOUT_MS = 3_000;
const DIGEST_TIMEOUT_MS = 3_000;
const RESET_PULSE_MS = 100;

const SILENT: EsptoolTerminal = { clean() {}, write() {}, writeLine() {} };

// Header byte codes for an ESP32 image (esptool-js _updateImageFlashParams, targets/esp32.js).
const MODE_CODES: Record<string, number> = { dio: 2, dout: 3, qio: 0, qout: 1 };
const FREQ_CODES: Record<string, number> = { "20m": 0x2, "26m": 0x1, "40m": 0x0, "80m": 0xf };
const SIZE_CODES: Record<string, number> = { "16MB": 0x40, "1MB": 0x00, "2MB": 0x10, "4MB": 0x20, "8MB": 0x30 };

const MESSAGES: Partial<Record<UsbFaultCode, string>> = {
  disconnected: "Board disconnected.",
  firmware_corrupt: "A firmware part does not fit this board.",
  no_bootloader: "The board did not enter download mode.",
  port_busy: "The port could not be opened.",
  read_failed: "Reading the board failed.",
  unknown_flash: "The board's memory could not be identified.",
  write_failed: "Writing or checking the firmware failed.",
  wrong_chip: "This board is not a classic ESP32 with 4 MB of flash.",
};

function usbError(code: UsbFaultCode): UsbError {
  return new UsbError(code, MESSAGES[code] ?? code);
}

function errorName(error: unknown): string {
  return typeof error === "object" && error !== null && typeof (error as { name?: unknown }).name === "string" ? (error as { name: string }).name : "";
}

function looksLost(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /device has been lost|disconnected|unplugged/i.test(message);
}

function flashBytes(size: string | undefined): number | null {
  const match = /^(\d+)(KB|MB)$/.exec(size ?? "");
  if (!match) return null;
  return Number(match[1]) * (match[2] === "MB" ? 1024 * 1024 : 1024);
}

// The sectors a part touches (esptool pads to 4 bytes; the stub erases whole sectors).
export function touchesStorage(offset: number, length: number): boolean {
  const start = Math.floor(offset / SECTOR) * SECTOR;
  const end = Math.ceil((offset + Math.ceil(length / 4) * 4) / SECTOR) * SECTOR;
  return start < STORAGE_END && end > STORAGE_START;
}

// True when an image at the bootloader offset already carries `settings` in
// header bytes 2-3, so esptool-js has nothing to rewrite.
export function headerMatches(image: Uint8Array, settings: FlashSettings): boolean {
  const mode = MODE_CODES[settings.flashMode];
  const freq = FREQ_CODES[settings.flashFreq];
  const size = SIZE_CODES[settings.flashSize];
  if (mode === undefined || freq === undefined || size === undefined) return false;
  return image.length >= 24 && image[0] === 0xe9 && image[2] === mode && image[3] === size + freq;
}

// Stands in for the port after a release timed out, so a late esptool-js
// disconnect cannot close the port the adapter has opened again.
const DETACHED: SerialPortLike = {
  close: async () => undefined,
  open: async () => undefined,
  readable: null,
  setSignals: async () => undefined,
  writable: null,
};

export interface EsptoolLoaderOptions {
  flashBaud?: number;
  readTimeoutMs?: number;
  releaseTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export function createEsptoolLoader(esptool: EsptoolModule, options: EsptoolLoaderOptions = {}): OpenLoader {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const releaseTimeoutMs = options.releaseTimeoutMs ?? RELEASE_TIMEOUT_MS;
  const readTimeoutMs = options.readTimeoutMs ?? READ_TIMEOUT_MS;
  let baud = options.flashBaud ?? FLASH_BAUD;

  return async (port) => {
    // Lost cable: the port's own event as well, because esptool-js 0.7.1's read
    // loop calls its callback only for errors that are not Error instances,
    // and a browser's DOMException is one (webserial.js readLoop).
    let lost = false;
    let markLost: () => void = () => undefined;
    const lostSignal = new Promise<never>((_, reject) => {
      markLost = () => reject(usbError("disconnected"));
    });
    lostSignal.catch(() => undefined);
    const onLost = () => {
      lost = true;
      markLost();
    };
    port.addEventListener?.("disconnect", onLost);
    // esptool-js keeps waiting on a lost port (up to the read timeout): end the call now.
    const guarded = <T>(work: Promise<T>): Promise<T> => {
      work.catch(() => undefined);
      return Promise.race([work, lostSignal]);
    };

    // Every esptool failure becomes one of the adapter's codes.
    const fault = (error: unknown, fallback: UsbFaultCode): UsbError => {
      const failure = classify(error, fallback);
      // For support: what esptool said (no board data in it), at which speed.
      console.warn(`[setup] usb ${failure.code} at ${baud} baud:`, error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      // A read or write that went wrong: later sessions stay at the ROM speed.
      if (failure.code === "read_failed" || failure.code === "write_failed") baud = ROM_BAUD;
      return failure;
    };
    const classify = (error: unknown, fallback: UsbFaultCode): UsbError => {
      if (lost || looksLost(error)) return usbError("disconnected");
      if (error instanceof UsbError) return error;
      if (error instanceof esptool.UnexpectedChipIdError || error instanceof esptool.UnexpectedChipMagicError) return usbError("wrong_chip");
      // Web Serial's open(): InvalidStateError (open elsewhere), NetworkError (another program).
      if (fallback === "no_bootloader" && (errorName(error) === "InvalidStateError" || errorName(error) === "NetworkError")) return usbError("port_busy");
      return usbError(fallback);
    };

    let transport: EsptoolTransport | null = null;
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!transport) throw new Error("no transport");
        const current = transport;
        const timeout = new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), releaseTimeoutMs);
        });
        // A late failure after the timeout is already handled here.
        const outcome = await Promise.race([current.disconnect().then(() => "done" as const, () => "failed" as const), timeout]);
        if (outcome === "timeout") current.updateDevice(DETACHED);
        // A lock that never came free, or a failed close: close the port directly if it lets us.
        if (outcome !== "done") await port.close().catch(() => undefined);
      } catch {
        await port.close().catch(() => undefined);
      } finally {
        clearTimeout(timer);
        transport?.setDeviceLostCallback(null);
        port.removeEventListener?.("disconnect", onLost);
      }
    };
    // EN low with IO0 high, then EN released: the chip starts its app.
    const resetAndClose = async () => {
      if (released) return;
      if (!lost && transport) {
        try {
          await transport.setDTR(false);
          await transport.setRTS(true);
          await sleep(RESET_PULSE_MS);
          await transport.setRTS(false);
        } catch {
          // a lost port cannot be reset; closing is all that is left
        }
      }
      await release();
    };

    let loader: EsptoolLoader;
    try {
      const opened = new esptool.Transport(port, false);
      transport = opened;
      opened.trace = () => undefined;
      opened.setDeviceLostCallback(onLost);
      loader = new esptool.ESPLoader({
        baudrate: baud,
        debugLogging: false,
        enableTracing: false,
        romBaudrate: ROM_BAUD,
        terminal: SILENT,
        transport: opened,
      });
      loader.FLASH_READ_TIMEOUT = readTimeoutMs;
      await guarded(loader.main("default_reset"));
      // esptool-js fell back to the ROM speed: so do later sessions.
      if (loader.baudrate === ROM_BAUD) baud = ROM_BAUD;
      if (loader.chip?.CHIP_NAME !== "ESP32") throw usbError("wrong_chip");
      if (loader.IS_STUB !== true) throw usbError("no_bootloader");
      const size = flashBytes(await guarded(loader.detectFlashSize()));
      if (size === null) throw usbError("unknown_flash");
      if (size < MIN_FLASH_BYTES) throw usbError("wrong_chip");
    } catch (error) {
      const failure = fault(error, "no_bootloader");
      await resetAndClose();
      throw failure;
    }

    const session: EspLoader = {
      async chipId() {
        try {
          const mac = await guarded(loader.chip!.readMac(loader));
          if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac) || /^(00:){5}00$|^(ff:){5}ff$/i.test(mac)) throw new Error("no chip address");
          return mac.toLowerCase();
        } catch (error) {
          throw fault(error, "read_failed");
        }
      },
      async eraseFlash() {
        try {
          await guarded(loader.eraseFlash());
        } catch (error) {
          throw fault(error, "write_failed");
        }
      },
      async readFlash(offset, size) {
        try {
          const data = await guarded(loader.readFlash(offset, size));
          // Exact bytes or a failure: never short, never padded.
          if (!(data instanceof Uint8Array) || data.length !== size) throw new Error(`short read: ${data instanceof Uint8Array ? data.length : typeof data} of ${size}`);
          // The stub ends every read with a 16-byte MD5 frame. esptool-js 0.7.1
          // leaves it unread, and the next command then fails ("Serial data
          // stream stopped"), so take it here; it is also a check of its own.
          if (!transport) throw new Error("no transport");
          const digest = await guarded(transport.read(DIGEST_TIMEOUT_MS));
          if (!(digest instanceof Uint8Array) || digest.length !== 16) throw new Error(`read digest frame: ${digest instanceof Uint8Array ? digest.length : typeof digest} bytes`);
          const digestHex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
          if (digestHex !== md5Hex(data)) throw new Error(`read digest differs for ${size} bytes at 0x${offset.toString(16)}`);
          const boardMd5 = await guarded(loader.flashMd5sum(offset, size));
          if (boardMd5 !== md5Hex(data)) throw new Error(`md5 differs for ${size} bytes at 0x${offset.toString(16)} (board answer ${String(boardMd5).length} chars)`);
          return data;
        } catch (error) {
          throw fault(error, "read_failed");
        }
      },
      resetAndClose,
      async writeFlash(parts, settings: FlashSettings, onProgress) {
        const refused = (part: { data: Uint8Array; offset: number }) =>
          !Number.isInteger(part.offset) ||
          part.offset < 0 ||
          part.data.length === 0 ||
          touchesStorage(part.offset, part.data.length) ||
          (part.offset === BOOTLOADER_OFFSET && !headerMatches(part.data, settings));
        if (parts.length === 0 || parts.some(refused)) throw usbError("firmware_corrupt");
        // Plain bytes of the parts before each one.
        const before: number[] = [];
        let sum = 0;
        for (const part of parts) {
          before.push(sum);
          sum += part.data.length;
        }
        let reported = 0;
        try {
          await guarded(
            loader.writeFlash({
              calculateMD5Hash: md5Hex,
              compress: true,
              eraseAll: false,
              fileArray: parts.map((part) => ({ address: part.offset, data: part.data })),
              flashFreq: settings.flashFreq,
              flashMode: settings.flashMode,
              flashSize: settings.flashSize,
              // esptool counts compressed bytes per part; the adapter wants plain bytes of all parts.
              reportProgress(fileIndex, written, total) {
                const part = parts[fileIndex];
                if (!part || total <= 0) return;
                const done = before[fileIndex] + Math.floor((Math.min(written, total) / total) * part.data.length);
                if (done > reported) {
                  reported = done;
                  onProgress(done);
                }
              },
            }),
          );
        } catch (error) {
          throw fault(error, "write_failed");
        }
      },
    };
    return session;
  };
}
