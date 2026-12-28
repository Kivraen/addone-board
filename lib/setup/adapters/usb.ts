// The USB adapter (Docs/plans/r5-browser-setup-design.md 1.1, 2.3, 4.3-4.4, 5.4).
// One serial port, used two ways in turn:
//
//   text mode    the board's app at 115200: boot lines, setup_* commands,
//                setup_event lines (lib/setup/serial-protocol.ts);
//   loader mode  the chip's ROM bootloader: read and write flash. The port is
//                handed to an injected loader (esptool-js on the page, a fake
//                in tests) and taken back when it is done.
//
// Everything that touches the outside is injected: the port picker, the
// loader, the firmware file reader, the clock. No setup rules live here: the
// plan comes from lib/setup/firmware-plan.ts and the flow from machine.ts.
//
// Never logs a command line: setup_provision carries the Wi-Fi password and
// the claim token.

import { detectAddOne, PARTITION_TABLE_OFFSET, PARTITION_TABLE_READ_BYTES, STORAGE_BYTES, STORAGE_START, partitionTableMatches } from "../firmware-plan";
import { localCommand, localSettingsFromInfo } from "../local";
import type { LocalSettings } from "../local";
import { encodeCommand, LineDecoder, MAX_SEND_ATTEMPTS, nextExchangeStep } from "../serial-protocol";
import type { RxEcho, SerialMessage, SetupCommandName } from "../serial-protocol";
import type {
  BoardEvent,
  BoardInfo,
  BoardLink,
  ClockVerdict,
  FirmwarePart,
  FirmwareRelease,
  Flasher,
  FlashFreq,
  FlashMode,
  FlashPlan,
  FlashSize,
  HomeInfo,
  LocalAck,
  ProbeResult,
  ProvisionAck,
  ProvisionPayload,
  ScannedNetwork,
  TestSignal,
} from "../types";

export const SETUP_BAUD_RATE = 115_200;

// The part of the Web Serial `SerialPort` this adapter uses.
export interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  addEventListener?(type: "disconnect", listener: () => void): void;
  close(): Promise<void>;
  open(options: { baudRate: number; bufferSize?: number }): Promise<void>;
  removeEventListener?(type: "disconnect", listener: () => void): void;
  setSignals(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
}

export interface FlashSettings {
  flashFreq: FlashFreq;
  flashMode: FlashMode;
  flashSize: FlashSize;
}

// One bootloader session. The port belongs to the loader until resetAndClose().
export interface EspLoader {
  // The chip's factory address, the same after every erase.
  chipId(): Promise<string>;
  eraseFlash(): Promise<void>;
  readFlash(offset: number, size: number): Promise<Uint8Array>;
  // Leaves the bootloader, resets the chip into its app and releases the port.
  resetAndClose(): Promise<void>;
  // `onProgress(written)` counts bytes of all parts together.
  writeFlash(parts: { data: Uint8Array; offset: number }[], settings: FlashSettings, onProgress: (written: number) => void): Promise<void>;
}

// Opens the port in the bootloader (reset with IO0 low). Throws when the chip
// does not answer.
export type OpenLoader = (port: SerialPortLike) => Promise<EspLoader>;

export type UsbFaultCode =
  | "no_port" // nothing chosen, or no board shows up
  | "serial_blocked" // the browser or a policy refused access
  | "port_busy" // another program holds the port
  | "disconnected" // cable pulled or board lost
  | "no_bootloader" // the chip did not enter download mode
  | "wrong_chip" // not a classic ESP32 with 4 MB of flash
  | "unknown_flash" // the board's flash chip did not identify itself
  | "flasher_missing" // the flashing tool could not be loaded
  | "read_failed" // a flash read failed (nothing was changed)
  | "firmware_download" // a firmware file could not be fetched
  | "firmware_corrupt" // a firmware file does not match the manifest
  | "write_failed" // writing or checking failed
  | "unreliable_link" // three damaged exchanges in a row
  | "no_answer" // the board's app did not answer
  | "setup_refused" // the board answered ok:false
  | "cancelled"; // abort() ended the work (Start over)

export class UsbError extends Error {
  constructor(
    public readonly code: UsbFaultCode,
    message?: string,
    // setup_refused: the board's error code.
    public readonly boardError: string | null = null,
  ) {
    super(message ?? code);
    this.name = "UsbError";
  }
}

// The board's error code on a refused setup command. One firmware code covers
// two cases: `not_available` is also sent when the board needs phone pairing
// first (FirmwareApp::ProvisioningGlue::provision, "This board needs pairing
// first."); that one gets its own code here.
export function refusalCode(error: string | null, message: string | null): string | null {
  if (error === "not_available" && message && /needs pairing/i.test(message)) return "pairing_required";
  return error;
}

export function usbFaultOf(error: unknown): UsbFaultCode | null {
  return error instanceof UsbError ? error.code : null;
}

export interface UsbTiming {
  // How long each try waits for a setup_response.
  answerTimeoutMs: number;
  // link.readHome(): how long a board with a saved network gets to join it.
  homeWindowMs: number;
  // link.open(): keep asking setup_info this long (the board may be booting).
  infoWindowMs: number;
  // Probe: listen this long after the reset for an AddOne sign (design 1.1 step 3).
  listenMs: number;
  // Probe: the longest wait for a board whose boot line says 2.0.0 or later.
  slowListenMs: number;
  // Probe: ask setup_info this long after the reset (after the boot lines).
  probeAskAfterMs: number;
  // The parts test: between setting the clock and reading it again.
  clockRunMs: number;
  // EN held low for the reset pulse.
  resetPulseMs: number;
  // setup_local: the board writes the habit, its days and its clock first.
  saveTimeoutMs: number;
  // setup_scan takes several seconds on the board.
  scanTimeoutMs: number;
}

export const DEFAULT_USB_TIMING: UsbTiming = {
  answerTimeoutMs: 2_000,
  clockRunMs: 2_200,
  homeWindowMs: 12_000,
  infoWindowMs: 9_000,
  listenMs: 3_000,
  probeAskAfterMs: 1_200,
  resetPulseMs: 100,
  saveTimeoutMs: 10_000,
  slowListenMs: 8_000,
  scanTimeoutMs: 15_000,
};

export interface UsbAdapterOptions {
  // Reads one firmware part (the page fetches it from its own host).
  fetchPart(part: FirmwarePart): Promise<Uint8Array>;
  now?: () => number;
  openLoader: OpenLoader;
  release: FirmwareRelease | null;
  // navigator.serial.requestPort() on the page. Must run inside a click.
  requestPort(): Promise<SerialPortLike>;
  sha256Hex?: (bytes: Uint8Array) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  timing?: Partial<UsbTiming>;
}

export interface UsbSetup {
  // Ends the work in flight at its next safe point (a write already handed to
  // the loader runs to its end). Later calls wait until the port is released.
  abort(): void;
  // Picks (or reuses) the port and opens it in text mode.
  connect(): Promise<void>;
  flasher: Flasher;
  link: BoardLink;
  // The board went away (cable pulled). Returns an unsubscribe.
  onDisconnect(cb: () => void): () => void;
}

async function defaultSha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function errorName(error: unknown): string {
  return typeof error === "object" && error !== null && typeof (error as { name?: unknown }).name === "string"
    ? (error as { name: string }).name
    : "";
}

// Web Serial reports a pulled cable as NetworkError "The device has been lost".
function looksLost(error: unknown): boolean {
  if (error instanceof UsbError) return error.code === "disconnected";
  const message = error instanceof Error ? error.message : String(error);
  return /device has been lost|disconnected|port is closed|unplugged/i.test(message);
}

type Answer = { error: string | null; kind: "response"; message?: string | null; ok: boolean; result: Record<string, unknown>; rx: RxEcho | null };

// --- Text mode -------------------------------------------------------------------------------

class TextSession {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private loop: Promise<void> | null = null;
  private stopping = false;
  open = false;

  constructor(
    private readonly port: SerialPortLike,
    private readonly onMessage: (message: SerialMessage) => void,
    private readonly onLost: () => void,
  ) {}

  async start(): Promise<void> {
    if (this.open) return;
    await this.port.open({ baudRate: SETUP_BAUD_RATE, bufferSize: 8192 });
    this.open = true;
    this.stopping = false;
    // IO0 high, EN released: the app runs. Some boards reset when the port
    // opens; the boot lines are then read like any other noise (design 5.4).
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => undefined);
    const readable = this.port.readable;
    if (!readable) throw new UsbError("port_busy", "The port has no readable stream.");
    const reader = readable.getReader();
    this.reader = reader;
    const decoder = new LineDecoder();
    this.loop = (async () => {
      let lost = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            lost = !this.stopping;
            break;
          }
          if (value) for (const message of decoder.push(value)) this.onMessage(message);
        }
      } catch {
        lost = !this.stopping;
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // already released
        }
      }
      if (lost) {
        this.open = false;
        this.onLost();
      }
    })();
  }

  async write(bytes: Uint8Array): Promise<void> {
    const writable = this.port.writable;
    if (!this.open || !writable) throw new UsbError("disconnected", "The port is closed.");
    const writer = writable.getWriter();
    try {
      await writer.write(bytes);
    } catch (error) {
      throw new UsbError(looksLost(error) ? "disconnected" : "unreliable_link", "Writing to the board failed.");
    } finally {
      writer.releaseLock();
    }
  }

  async pulseReset(pulseMs: number, sleep: (ms: number) => Promise<void>): Promise<void> {
    // RTS drives EN, DTR drives IO0 on the usual auto-reset circuit.
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: true });
    await sleep(pulseMs);
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: false });
  }

  async stop(): Promise<void> {
    if (!this.open) return;
    this.stopping = true;
    try {
      await this.reader?.cancel();
    } catch {
      // the port may already be gone
    }
    await this.loop;
    this.reader = null;
    this.loop = null;
    this.open = false;
    try {
      await this.port.close();
    } catch {
      // closing a lost port throws; nothing to do
    }
  }
}

// --- setup_info result -----------------------------------------------------------------------

const STRING_FIELDS = [
  "hardware_profile",
  "identity_env",
  "identity_min_firmware_version",
  "identity_scheme",
  "identity_state",
  "last_failure_reason",
  "provisioning_state",
  "state",
] as const;
const BOOLEAN_FIELDS = ["has_operating_token", "pending_claim", "ready_for_tracking", "registered", "rtc_present", "standalone", "time_set", "wifi_connected"] as const;

export function boardInfoFromResult(result: Record<string, unknown>): BoardInfo {
  const text = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);
  const info: BoardInfo = {
    firmware_version: text(result.firmware_version),
    hardware_uid: text(result.hardware_uid),
  };
  for (const key of STRING_FIELDS) {
    if (typeof result[key] === "string") info[key] = result[key] as string;
  }
  for (const key of BOOLEAN_FIELDS) {
    if (typeof result[key] === "boolean") info[key] = result[key] as boolean;
  }
  if (info.standalone) info.local = localSettingsFromInfo(result.local);
  if (typeof result.protocol === "number") info.protocol = result.protocol;
  return info;
}

function homeFromResult(result: Record<string, unknown>): HomeInfo {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const address = text(result.address);
  const key = text(result.key);
  const name = text(result.name);
  // They become a link: only what a board can send.
  return {
    address: /^\d{1,3}(\.\d{1,3}){3}$/.test(address) ? address : "",
    key: /^[0-9a-f]{32}$/.test(key) ? key : "",
    name: /^[a-z0-9-]+\.local$/.test(name) ? name : "",
    network: text(result.network),
  };
}

// --- The adapter ------------------------------------------------------------------------------

export function createUsbSetup(options: UsbAdapterOptions): UsbSetup {
  const timing: UsbTiming = { ...DEFAULT_USB_TIMING, ...options.timing };
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());
  const sha256Hex = options.sha256Hex ?? defaultSha256Hex;

  let port: SerialPortLike | null = null;
  let text: TextSession | null = null;
  // Start over: ask for the port again, so a wrong pick can be put right.
  let askAgain = false;

  // One piece of work holds the port at a time. abort() bumps the count; the
  // work that began under an older count stops at its next checkpoint.
  let lane: Promise<unknown> = Promise.resolve();
  let abortCount = 0;
  let activeToken = 0;
  const abortHooks = new Set<() => void>();
  function exclusive<A extends unknown[], T>(fn: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
    return (...args: A) => {
      const run = lane.then(() => {
        activeToken = abortCount;
        return fn(...args);
      });
      lane = run.catch(() => undefined);
      return run;
    };
  }
  function checkAbort() {
    if (activeToken !== abortCount) throw new UsbError("cancelled", "Stopped.");
  }
  async function pause(ms: number) {
    checkAbort();
    let wake: () => void = () => undefined;
    const woken = new Promise<void>((resolve) => {
      wake = resolve;
    });
    abortHooks.add(wake);
    try {
      await Promise.race([sleep(ms), woken]);
    } finally {
      abortHooks.delete(wake);
    }
    checkAbort();
  }
  function abort() {
    askAgain = true;
    abortCount += 1;
    for (const waiter of waiters.values()) waiter.reject(new UsbError("cancelled", "Stopped."));
    waiters.clear();
    for (const wake of [...abortHooks]) wake();
  }
  let portLost = false;
  let commandCounter = 0;
  // Lines seen while listening during the probe; null when not listening.
  let listening: string[] | null = null;

  const eventListeners = new Set<(event: BoardEvent) => void>();
  const disconnectListeners = new Set<() => void>();
  // Hears the button while the parts test runs; null when it does not.
  let onTestSignal: ((signal: TestSignal) => void) | null = null;
  // The board is in bench mode, where it refuses a setup ("busy").
  let inTest = false;
  const waiters = new Map<string, { reject: (error: unknown) => void; resolve: (answer: Answer) => void }>();

  const notifyLost = () => {
    if (portLost) return;
    portLost = true;
    for (const waiter of waiters.values()) waiter.reject(new UsbError("disconnected", "Board disconnected."));
    waiters.clear();
    for (const cb of [...disconnectListeners]) cb();
  };
  const onPortDisconnect = () => notifyLost();

  const onMessage = (message: SerialMessage) => {
    if (listening) {
      // detectAddOne() reads the type of JSON lines; the parsed form is all we keep.
      if (message.kind === "text") listening.push(message.line);
      else if (message.kind === "setup_response" || message.kind === "qa_response") listening.push(JSON.stringify({ type: message.kind }));
    }
    if (message.kind === "setup_response") {
      const waiter = waiters.get(message.id);
      if (waiter) {
        waiters.delete(message.id);
        waiter.resolve({ error: message.error, kind: "response", message: message.message ?? null, ok: message.ok, result: message.result, rx: message.rx });
      }
      return;
    }
    if (message.kind === "qa_response" && message.id) {
      const waiter = waiters.get(message.id);
      if (waiter) {
        waiters.delete(message.id);
        waiter.resolve({ error: null, kind: "response", ok: message.ok, result: message.result, rx: null });
      }
      return;
    }
    if (message.kind === "qa_event" && message.payload.event === "button") {
      if (message.payload.kind === "short_press") onTestSignal?.("press");
      else if (message.payload.kind === "long_hold") onTestSignal?.("hold");
      return;
    }
    if (message.kind === "text" && onTestSignal && /^AddOne firmware /.test(message.line)) onTestSignal("restarted");
    if (message.kind === "setup_event") {
      for (const cb of [...eventListeners]) cb(message.event);
    }
  };

  function requirePort(): SerialPortLike {
    if (!port || portLost) throw new UsbError("disconnected", "No board connected.");
    return port;
  }

  async function startText(): Promise<TextSession> {
    const current = requirePort();
    if (!text) text = new TextSession(current, onMessage, notifyLost);
    if (!text.open) {
      try {
        await text.start();
      } catch (error) {
        if (error instanceof UsbError) throw error;
        // InvalidStateError: already open elsewhere in this page; NetworkError:
        // another program holds it.
        throw new UsbError(portLost ? "disconnected" : "port_busy", "The port could not be opened.");
      }
    }
    return text;
  }

  async function stopText(): Promise<void> {
    await text?.stop();
  }

  function waitForAnswer(id: string, timeoutMs: number): Promise<Answer | { kind: "timeout" }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      waiters.set(id, {
        reject: (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        },
        resolve: (answer) => {
          if (settled) return;
          settled = true;
          resolve(answer);
        },
      });
      void sleep(timeoutMs).then(() => {
        if (settled) return;
        settled = true;
        waiters.delete(id);
        resolve({ kind: "timeout" });
      });
    });
  }

  // One command with the echo check and resend (serial-protocol.ts).
  async function request(cmd: SetupCommandName, fields: Record<string, unknown> = {}, timeoutMs = timing.answerTimeoutMs, maxSends?: number) {
    checkAbort();
    const session = await startText();
    commandCounter += 1;
    const sent = encodeCommand(cmd, `w${commandCounter}`, fields);
    for (let attempts = 1; ; attempts += 1) {
      const answer = waitForAnswer(sent.id, timeoutMs);
      try {
        await session.write(sent.wire);
      } catch (error) {
        waiters.delete(sent.id);
        answer.catch(() => undefined);
        throw error;
      }
      const outcome = await answer;
      // `maxSends` lowers the resend limit (the probe asks once).
      const counted = maxSends !== undefined && attempts >= maxSends ? MAX_SEND_ATTEMPTS : attempts;
      const step = nextExchangeStep(sent, outcome, counted);
      checkAbort();
      if (step.action === "resend") continue;
      if (step.action === "fail") throw new UsbError(step.reason);
      const response = outcome as Answer;
      if (!response.ok) throw new UsbError("setup_refused", `The board refused ${cmd}.`, refusalCode(response.error, response.message ?? null));
      return response.result;
    }
  }

  // One bench command (FirmwareApp::processFactoryQaCommand_). These lines carry
  // no check, so only commands that may arrive twice are sent this way. Null: no answer.
  async function bench(cmd: string, fields: Record<string, unknown> = {}, sends = MAX_SEND_ATTEMPTS): Promise<{ ok: boolean; result: Record<string, unknown> } | null> {
    checkAbort();
    const session = await startText();
    commandCounter += 1;
    const id = `t${commandCounter}`;
    const wire = new TextEncoder().encode(`${JSON.stringify({ cmd, id, ...fields })}\n`);
    for (let attempt = 0; attempt < sends; attempt += 1) {
      const answer = waitForAnswer(id, timing.answerTimeoutMs);
      try {
        await session.write(wire);
      } catch (error) {
        waiters.delete(id);
        answer.catch(() => undefined);
        throw error;
      }
      const outcome = await answer;
      checkAbort();
      if (outcome.kind === "response") return { ok: outcome.ok, result: outcome.result };
    }
    return null;
  }

  // Finds the clock chip, sets it when it has no time, and sees that it runs.
  async function testClock(utcSeconds: number): Promise<ClockVerdict | null> {
    const status = await bench("rtc_status");
    if (!status?.ok) return null;
    if (status.result.present !== true) return "missing";
    let before = status.result.lost_power === true ? null : status.result.rtc_epoch;
    if (typeof before !== "number") {
      if (!(await bench("rtc_set", { epoch: utcSeconds }))?.ok) return "stopped";
      before = utcSeconds;
    }
    await pause(timing.clockRunMs);
    const after = await bench("rtc_read");
    return after?.ok && typeof after.result.rtc_epoch === "number" && after.result.rtc_epoch > (before as number) ? "working" : "stopped";
  }

  // A restart ends the bench mode too.
  async function restart(session: TextSession): Promise<void> {
    await session.pulseReset(timing.resetPulseMs, sleep);
    inTest = false;
    await pause(timing.probeAskAfterMs);
  }

  async function leaveTest(): Promise<void> {
    onTestSignal = null;
    if (!inTest) return;
    let confirmed = false;
    try {
      confirmed = (await bench("qa_exit"))?.ok === true;
    } catch (error) {
      const fault = usbFaultOf(error);
      if (fault === "disconnected" || fault === "cancelled") throw error;
    }
    if (confirmed) {
      inTest = false;
      return;
    }
    try {
      await restart(await startText());
    } catch (error) {
      if (usbFaultOf(error) === "cancelled") throw error;
      // Still in the test, where it refuses a setup. Connecting again restarts
      // it, and asks for the port in case this one is stuck.
      askAgain = true;
      throw new UsbError("disconnected", "The board could not be taken out of the test.");
    }
  }

  async function withLoader<T>(work: (loader: EspLoader) => Promise<T>, failure: UsbFaultCode): Promise<T> {
    const current = requirePort();
    await stopText();
    let loader: EspLoader;
    try {
      loader = await options.openLoader(current);
    } catch (error) {
      if (error instanceof UsbError) throw error;
      throw new UsbError(portLost || looksLost(error) ? "disconnected" : "no_bootloader", "The board did not enter download mode.");
    }
    let closed = false;
    try {
      checkAbort();
      const result = await work(loader);
      closed = true;
      await loader.resetAndClose();
      return result;
    } catch (error) {
      if (error instanceof UsbError && error.code !== "disconnected") throw error;
      throw new UsbError(portLost || looksLost(error) ? "disconnected" : failure, error instanceof Error ? error.message : undefined);
    } finally {
      if (!closed) await loader.resetAndClose().catch(() => undefined);
    }
  }

  async function connect(): Promise<void> {
    if (askAgain) {
      await stopText().catch(() => undefined);
      askAgain = false;
      if (port) port.removeEventListener?.("disconnect", onPortDisconnect);
      port = null;
      text = null;
    }
    if (port && !portLost) {
      await startText();
      return;
    }
    if (port) port.removeEventListener?.("disconnect", onPortDisconnect);
    port = null;
    text = null;
    let chosen: SerialPortLike;
    try {
      chosen = await options.requestPort();
    } catch (error) {
      // NotFoundError: the user closed the list or no board showed up.
      // SecurityError: blocked by the browser, a policy, or a missing click.
      throw new UsbError(errorName(error) === "SecurityError" ? "serial_blocked" : "no_port", "No port was chosen.");
    }
    port = chosen;
    portLost = false;
    port.addEventListener?.("disconnect", onPortDisconnect);
    await startText();
  }

  // Probe (design 4.3): reset, listen for an AddOne sign, then read the
  // partition table and all 20 KB of storage in the bootloader.
  let probedChipId: string | null = null;

  async function probe(): Promise<ProbeResult> {
    probedChipId = null;
    const session = await startText();
    const lines: string[] = [];
    listening = lines;
    let info: BoardInfo | null = null;
    const started = now();
    try {
      await restart(session);
      try {
        // One quiet try: older AddOne firmware has no setup_info, a foreign
        // firmware ignores the line. Neither is an error here.
        info = boardInfoFromResult(await request("setup_info", {}, Math.max(1, timing.listenMs - (now() - started)), 1));
      } catch (error) {
        const fault = usbFaultOf(error);
        if (fault === "disconnected" || fault === "cancelled") throw error;
      }
      if (!info && Number(detectAddOne(lines).version?.split(".")[0] ?? 0) >= 2) {
        // 2.1.0 and 2.1.1 answer only after their start pattern (about 4.5 s).
        try {
          info = boardInfoFromResult(await request("setup_info", {}, Math.max(1, timing.slowListenMs - (now() - started)), 1));
        } catch (error) {
          const fault = usbFaultOf(error);
          if (fault === "disconnected" || fault === "cancelled") throw error;
        }
      }
      const left = timing.listenMs - (now() - started);
      if (left > 0 && !info) await pause(left);
    } finally {
      listening = null;
    }

    const release = options.release;
    return withLoader(async (loader) => {
      const chipId = await loader.chipId();
      probedChipId = chipId;
      const partitionTable = await loader.readFlash(PARTITION_TABLE_OFFSET, PARTITION_TABLE_READ_BYTES);
      let partitionTableReread: Uint8Array | null = null;
      checkAbort();
      if (!release || !partitionTableMatches(partitionTable, release.partitionTable)) {
        // A mismatch counts only when a second read agrees (firmware-plan.ts).
        partitionTableReread = await loader.readFlash(PARTITION_TABLE_OFFSET, PARTITION_TABLE_READ_BYTES);
      }
      checkAbort();
      const storage = await loader.readFlash(STORAGE_START, STORAGE_BYTES);
      return { bootLines: lines, chipId, info, partitionTable, partitionTableReread, storage };
    }, "read_failed");
  }

  async function flash(plan: FlashPlan, choice: { erase: boolean }, onProgress: (fraction: number) => void): Promise<void> {
    // Every part is read and checked before the board is touched.
    const parts: { data: Uint8Array; offset: number }[] = [];
    for (const part of plan.parts) {
      let data: Uint8Array;
      try {
        data = await options.fetchPart(part);
      } catch {
        throw new UsbError("firmware_download", `Could not load ${part.name}.`);
      }
      if (data.length !== part.size || (await sha256Hex(data)) !== part.sha256) {
        throw new UsbError("firmware_corrupt", `${part.name} does not match the release.`);
      }
      parts.push({ data, offset: part.offset });
      checkAbort();
    }
    const total = parts.reduce((sum, part) => sum + part.data.length, 0);
    // Erasing 4 MB takes a while; give it a share of the bar.
    const eraseShare = choice.erase ? Math.ceil(total / 10) : 0;
    const report = (done: number) => onProgress(Math.min(1, done / (total + eraseShare)));
    report(0);
    await withLoader(async (loader) => {
      // The choice was made for the board read before. Another one may sit on
      // this port by now: write nothing, connect and read again.
      if ((await loader.chipId()) !== probedChipId) throw new UsbError("disconnected", "This is not the board that was read.");
      if (choice.erase) {
        await loader.eraseFlash();
        report(eraseShare);
      }
      await loader.writeFlash(parts, { flashFreq: plan.flashFreq, flashMode: plan.flashMode, flashSize: plan.flashSize }, (written) =>
        report(eraseShare + written),
      );
    }, "write_failed");
    report(total + eraseShare);
  }

  const link: BoardLink = {
    kind: "usb",
    cancel: exclusive(async () => {
      await request("setup_cancel");
    }),
    close: exclusive(async () => {
      listening = null;
      await stopText();
    }),
    onEvent(cb) {
      eventListeners.add(cb);
      return () => eventListeners.delete(cb);
    },
    // setup_info, asked again until the board answers (it may be booting
    // after an install) or the window closes.
    open: exclusive(async (): Promise<BoardInfo> => {
      const deadline = now() + timing.infoWindowMs;
      for (;;) {
        try {
          return boardInfoFromResult(await request("setup_info"));
        } catch (error) {
          if (usbFaultOf(error) !== "no_answer" || now() >= deadline) throw error;
        }
      }
    }),
    provision: exclusive(async (payload: ProvisionPayload): Promise<ProvisionAck> => {
      // No claim token or session: nothing the board could claim with. Refused
      // here, before the Wi-Fi password goes anywhere.
      if (typeof payload.claim_token !== "string" || !payload.claim_token || typeof payload.onboarding_session_id !== "string" || !payload.onboarding_session_id) {
        return { accepted: false, message: "missing_claim", next_step: "retry" };
      }
      try {
        const result = await request("setup_provision", { ...payload });
        return {
          accepted: result.accepted === true,
          message: typeof result.message === "string" ? result.message : null,
          next_step: typeof result.next_step === "string" ? result.next_step : "retry",
        };
      } catch (error) {
        if (error instanceof UsbError && error.code === "setup_refused") {
          return { accepted: false, message: error.boardError, next_step: "retry" };
        }
        throw error;
      }
    }),
    setUpLocally: exclusive(async (settings: LocalSettings, utcSeconds: number, confirmDate: boolean): Promise<LocalAck> => {
      const result = await request("setup_local", localCommand(settings, utcSeconds, confirmDate), timing.saveTimeoutMs);
      return { keepsTime: result.keeps_time === true };
    }),
    readHome: exclusive(async (): Promise<HomeInfo | null> => {
      const deadline = now() + timing.homeWindowMs;
      for (;;) {
        let home: HomeInfo;
        try {
          home = homeFromResult(await request("setup_home"));
        } catch (error) {
          if (error instanceof UsbError && error.code === "setup_refused") return null;
          throw error;
        }
        if (!home.network || home.address || now() >= deadline) return home;
        await pause(1_000);
      }
    }),
    startTest: exclusive(async (utcSeconds: number, onSignal: (signal: TestSignal) => void): Promise<ClockVerdict | null> => {
      // Open only on a board that is not set up. The small build never answers.
      const status = await bench("qa_status", {}, 2);
      if (!status?.ok || status.result.available !== true) return null;
      try {
        inTest = true;
        if ((await bench("button_test", { enabled: true }))?.ok) {
          // Presses count from here on, also while the clock is looked at.
          onTestSignal = onSignal;
          onSignal("open");
          const verdict = await testClock(utcSeconds);
          if (verdict) return verdict;
        }
      } catch (error) {
        const fault = usbFaultOf(error);
        if (fault === "disconnected" || fault === "cancelled") throw error;
      }
      await leaveTest();
      return null;
    }),
    endTest: exclusive(leaveTest),
    scanNetworks: exclusive(async (): Promise<ScannedNetwork[]> => {
      const result = await request("setup_scan", {}, timing.scanTimeoutMs);
      const list = Array.isArray(result.networks) ? result.networks : [];
      return list.flatMap((entry): ScannedNetwork[] => {
        if (typeof entry !== "object" || entry === null) return [];
        const { auth_mode, rssi, secure, ssid } = entry as Record<string, unknown>;
        if (typeof ssid !== "string" || ssid.length === 0) return [];
        return [{
          ...(typeof auth_mode === "string" ? { auth_mode } : {}),
          rssi: typeof rssi === "number" ? rssi : -100,
          secure: secure === true,
          ssid,
        }];
      });
    }),
  };

  return {
    abort,
    connect: exclusive(connect),
    flasher: { flash: exclusive(flash), probe: exclusive(probe) },
    link,
    onDisconnect(cb) {
      disconnectListeners.add(cb);
      return () => disconnectListeners.delete(cb);
    },
  };
}
