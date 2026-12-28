// A fake AddOne board behind a fake serial port and a fake bootloader, for
// `?fake=board` on the page and for the node tests. It drives the real USB
// adapter (lib/setup/adapters/usb.ts), so practice mode runs the same code as
// a real board, down to the framing, the echo check and the resend.
//
// It behaves like the chip where that matters to the adapter: boot lines and
// log noise around every answer, lines cut into random chunks, a reset on the
// RTS pulse, a bootloader that owns the port, and a cable that can be pulled.
// Nothing leaves the page.
//
// With a practice cloud (fake-cloud.ts) it also takes `setup_provision` and
// `setup_cancel` as the S3 firmware will: join the network, redeem the claim,
// report each step as a `setup_event`, and `setup_scan` as the S5 firmware
// does (a few seconds, then the list; the last list again inside the 10 s
// cooldown). Without one it answers them `not_available`, as the S2
// firmware did; `old_firmware` answers them so as well.

import { crc32Hex } from "../../../lib/setup/serial-protocol";
import { assertPracticeHost } from "./page-rules";
import type { EspLoader, FlashSettings, SerialPortLike } from "../../../lib/setup/adapters/usb";
import type { FirmwarePart, FirmwareRelease } from "../../../lib/setup/types";

export const FAKE_SCENARIOS = [
  "fresh", // bare, erased chip: install, erase pre-ticked
  "new_board", // the same with today's firmware: every step, with or without an account (the practice copy starts here)
  "test_no_clock", // the same, and its test finds no clock chip
  "update", // AddOne board on an older version: update without erase
  "same", // already on this version: nothing to write, reinstall offered
  "own_firmware", // the owner's own build (-mine), lower number: it stays, replacing is a choice
  "newer", // a set-up board newer than the page: it stays, its Wi-Fi can change
  "unknown_data", // data from other firmware, same layout: keep or erase
  "other_layout", // other firmware and another partition layout: erase required
  "test_id", // AddOne board with a dev identity: warning
  "noisy", // first copy of each command arrives damaged: the adapter resends
  "reset_on_open", // board reboots whenever the port opens
  "no_port", // the user closes the port list / no board shows up
  "blocked", // the browser or a policy refuses serial access
  "port_busy", // another program holds the port
  "no_bootloader", // the chip never enters download mode
  "read_fails", // a flash read fails during the probe
  "write_fails", // writing stops part way
  "write_fails_update", // writing stops part way on an AddOne board (its days stay)
  "unplug_probe", // cable pulled while the board is being read
  "unplug_flash", // cable pulled while writing
  "no_info", // after installing, the board never answers setup_info
  "unreliable", // every command line arrives damaged
  "damaged_identity", // the board reports identity storage damage
  "bad_firmware_file", // a firmware file on the host does not match its manifest
  "unsupported", // pretend this browser has no Web Serial
  // After the firmware (practice cloud): the board already runs this version.
  "ready", // not set up yet: sign in, Wi-Fi, done
  "wrong_code", // the first sign-in code is refused
  "expired_sign_in", // the sign-in lapses during setup: sign in again
  "wrong_password", // the router refuses the first password
  "not_found", // the first network name is never found
  "registration_closed", // new boards are switched off on the server
  "claim_refused", // AddOne refuses the claim (too many new boards)
  "owned_elsewhere", // the board still belongs to another account
  "other_account", // a set-up board that is not in this account
  "unplug_provision", // cable pulled while the board joins: it carries on
  "cancel", // the board keeps joining until you cancel
  "old_firmware", // firmware that answers not_available to setup_provision
  "wrong_password_saved", // a set-up board in this account: wrong password, back on its saved network
  "name_refused", // the server refuses the first name to show the board under
  "username_taken", // somebody has the first @username
  "username_elsewhere", // a username was chosen in the app while the question was open
  "username_refused", // no username is allowed
  "two_boards", // has a name others can see, and an earlier board: asked about both boards
  "habit_stays_fails", // the same, and the first answer to the question is not saved
  "habit_stays", // a habit stays in the app beside the new board
  "shown_before", // answered "Show" before: not asked again
  "private_before", // answered "Keep private" before: not asked again
  "show_lost", // the answer is saved, but the page does not hear of it
  "show_fails", // the answer cannot be saved the first time
  "late_join", // the first tries fail, then the board is claimed and nothing on USB says so
  "claim_deadline", // on the Wi-Fi, but AddOne never confirms it
  "board_stopped", // the attempt ends on the board with no failure first (cancelled elsewhere)
  "busy", // the board is busy the first time (update check, reset, bench test)
  "storage_failed", // the board cannot save the first setup
  "no_networks", // the board's Wi-Fi scan finds nothing: type the name
  "scan_late", // the board joins its saved Wi-Fi first: no networks, then a refusal, then the list
  "scan_never", // every scan is refused: type the name
  // The habit step after the claim (practice cloud).
  "name_save_fails", // saving the habit fails the first time: try again
  "finalize_fails", // the habit saves, finishing the setup fails the first time: try again
  "started_over", // a board of this account that was reset: its days come back, no habit step
  "app_habit", // a new board of someone who started a habit in the app: it moves over, no habit step
  "unfinished_days", // started over, closed at the question which days to keep
  "unfinished", // a board in this account whose habit was never named: finish it
  "another_unfinished", // a fresh board, while another board of this account waits for its habit: it must not interrupt
  "no_longer_owned", // an old unfinished board was given away (not offered); this one leaves the account before its habit
  "save_sign_in_expires", // the sign-in lapses at the habit save: sign in again, finish it
  "no_simple", // firmware without modes: the cloud refuses Simple, Goal works
  // Firmware that runs without an account (setup_local). The boards above are
  // older firmware as far as this goes: they do not report `standalone`.
  "no_account", // a new board: habit, save, done
  "no_account_again", // already running without an account: change its habit or clock
  "no_account_back", // runs without an account, was in one before: only its email (any but other@example.com) takes it back
  "no_account_no_clock", // no clock chip: it forgets the time without power
  "no_account_storage_failed", // the board cannot save the first time
  "no_account_wrong_password", // its home Wi-Fi refuses the first password
  "no_account_date_check", // the computer's date would lose days on the board
] as const;

// Scenarios where the board runs this release and is not set up.
const ON_RELEASE: ReadonlySet<string> = new Set([
  "ready",
  "wrong_code",
  "expired_sign_in",
  "wrong_password",
  "not_found",
  "registration_closed",
  "claim_refused",
  "owned_elsewhere",
  "other_account",
  "unplug_provision",
  "cancel",
  "old_firmware",
  "wrong_password_saved",
  "late_join",
  "claim_deadline",
  "board_stopped",
  "busy",
  "storage_failed",
  "no_networks",
  "scan_late",
  "scan_never",
  "name_save_fails",
  "finalize_fails",
  "started_over",
  "app_habit",
  "unfinished",
  "unfinished_days",
  "another_unfinished",
  "no_longer_owned",
  "save_sign_in_expires",
  "no_simple",
  "no_account",
  "no_account_again",
  "no_account_back",
  "no_account_no_clock",
  "no_account_date_check",
  "no_account_storage_failed",
  "no_account_wrong_password",
]);
// Boards with the button and clock test. The others answer that they have none.
const HAS_TEST: ReadonlySet<string> = new Set(["new_board", "test_no_clock"]);
// Boards that are set up (an owner, an operating token, a saved network).
const SET_UP: ReadonlySet<string> = new Set(["update", "same", "newer", "own_firmware", "other_account", "wrong_password_saved", "unfinished", "unfinished_days"]);

// The firmware's refusal text per server reason
// (ProvisioningService::claimRefusalMessage, firmware/src/provisioning_service.cpp).
export function boardRefusalMessage(serverReason: string): string {
  switch (serverReason) {
    case "owned_by_other_account":
      return "This board belongs to another account.";
    case "account_registration_limit":
      return "This account has added the maximum number of new boards for now.";
    case "registration_limit":
    case "claim_limit":
      return "Too many new boards are being added right now.";
    case "registration_closed":
      return "New boards cannot be added right now.";
    case "legacy_claim_closed":
    case "firmware_too_old":
      return "This board needs current firmware.";
    default:
      return "AddOne did not accept this board.";
  }
}

export type FakeScenario = (typeof FAKE_SCENARIOS)[number];

export function isFakeScenario(value: string | null | undefined): value is FakeScenario {
  return typeof value === "string" && (FAKE_SCENARIOS as readonly string[]).includes(value);
}

// The board's mode as it reports it to the cloud (board recipes, Contract v1:
// snapshot settings.recipe and recipe_caps). A factory-fresh board on this
// firmware runs Simple; a board set up before modes runs Weekly goal; firmware
// without modes (no_simple) has engine 0.
export interface FakeBoardRecipe {
  engine: number;
  id: "simple" | "weekly_goal";
}

// The practice cloud's claim, as the board's claim loop calls it.
export interface FakeClaimCloud {
  redeem(claim: { claimToken: string; hardwareUid: string; recipe?: FakeBoardRecipe; sessionId: string }):
    | { kind: "claimed" }
    | { kind: "retry"; reason: string }
    | { kind: "failed"; message: string; reason: string };
}

export interface FakeBoardOptions {
  // With it, setup_provision works (S3 behaviour); without, not_available.
  cloud?: FakeClaimCloud | null;
  scenario?: FakeScenario;
  // For tests: the board answers nothing before this long after its boot line
  // (firmware 2.1.0 plays its start pattern first).
  startMs?: number;
  // For tests: the version already on an AddOne board.
  version?: string;
  // For tests: how long the board takes over setup_local.
  saveMs?: number;
  // Multiplies every delay. 0 in tests; 1 on the page.
  speed?: number;
  // Random source for chunking and noise; seeded in tests.
  random?: () => number;
}

export const FAKE_RELEASE_VERSION = "2.2.1";
const OWN_VERSION = "1.0.9-mine.1";
const OLDER_VERSION = "1.0.2";
const NEWER_VERSION = "2.3.0";
export const FAKE_UID = "AK_FAKE0123456789ABCDEF01";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// A plausible partition table: entries start 0xAA 0x50, then 0xFF padding.
function makeTable(seed: number): Uint8Array {
  const table = new Uint8Array(0xc00).fill(0xff);
  for (let entry = 0; entry < 6; entry += 1) {
    const at = entry * 32;
    table[at] = 0xaa;
    table[at + 1] = 0x50;
    for (let i = 2; i < 32; i += 1) table[at + i] = (seed * 31 + entry * 7 + i) & 0xff;
  }
  return table;
}

function makePart(name: string, size: number): Uint8Array {
  const data = new Uint8Array(size);
  let x = name.length * 2654435761;
  for (let i = 0; i < size; i += 1) {
    x = (x * 1103515245 + 12345) >>> 0;
    data[i] = x >>> 24;
  }
  if (name === "bootloader" || name === "firmware") {
    data[0] = 0xe9; // image magic
    data[2] = 2; // dio
    data[3] = 0x20; // 4MB, 40m
  }
  return data;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function lostError(): Error {
  const error = new Error("The device has been lost.");
  error.name = "NetworkError";
  return error;
}

function domError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

export interface FakeBoard {
  fetchPart(part: FirmwarePart): Promise<Uint8Array>;
  openLoader(port: SerialPortLike): Promise<EspLoader>;
  port: FakeSerialPort;
  // Its button, pressed and let go. Heard only while the parts are tested.
  pressButton(): void;
  release: FirmwareRelease;
  requestPort(): Promise<SerialPortLike>;
  readonly scenario: FakeScenario;
  // For tests: what the fake flash holds now.
  readonly world: {
    chipId: string;
    erased: number;
    firmwareVersion: string | null;
    cancels: number;
    claimed: boolean;
    commandsReceived: string[];
    identityCreated: boolean;
    // What setup_local saved, as setup_info gives it back; null: nothing yet.
    local: Record<string, unknown> | null;
    // The clock the last setup_local set.
    localUtc: number | null;
    // The home Wi-Fi it joined without an account; empty: none.
    homeNetwork: string;
    // Radio scans run (a request inside the cooldown runs none).
    scans: number;
    pendingClaim: boolean;
    provisions: number;
    resets: number;
    writes: number;
  };
  // Pull the cable.
  unplug(): void;
}

export interface FakeSerialPort extends SerialPortLike {
  readonly isOpen: boolean;
}

export async function createFakeBoard(options: FakeBoardOptions = {}): Promise<FakeBoard> {
  assertPracticeHost();
  const scenario: FakeScenario = options.scenario ?? "fresh";
  const speed = options.speed ?? 1;
  const random = options.random ?? Math.random;
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms * speed));

  // --- The release the page offers ---------------------------------------------------
  const ourTable = makeTable(1);
  const partData: Record<FirmwarePart["name"], Uint8Array> = {
    boot_app0: makePart("boot_app0", 0x2000),
    bootloader: makePart("bootloader", 0x4a10),
    firmware: makePart("firmware", 0xd2f40),
    partitions: ourTable,
  };
  const offsets = { boot_app0: 0xe000, bootloader: 0x1000, firmware: 0x10000, partitions: 0x8000 } as const;
  const parts: FirmwarePart[] = [];
  for (const name of ["bootloader", "partitions", "boot_app0", "firmware"] as const) {
    parts.push({ name, offset: offsets[name], sha256: await sha256Hex(partData[name]), size: partData[name].length });
  }
  const release: FirmwareRelease = {
    flashFreq: "40m",
    flashMode: "dio",
    flashSize: "4MB",
    partitionTable: ourTable,
    parts,
    version: FAKE_RELEASE_VERSION,
  };

  // --- What the chip holds -------------------------------------------------------------
  const usedStorage = () => {
    const storage = new Uint8Array(0x5000).fill(0xff);
    storage.fill(0x00, 0x1000, 0x1040); // a used page, not the first one
    return storage;
  };
  const flashState = {
    // "addone": our app; "other": someone else's; null: nothing.
    app: null as "addone" | "other" | null,
    storage: new Uint8Array(0x5000).fill(0xff) as Uint8Array,
    table: new Uint8Array(0xc00).fill(0xff) as Uint8Array,
    version: null as string | null,
  };
  switch (scenario) {
    case "fresh":
    case "new_board":
    case "test_no_clock":
    case "no_port":
    case "blocked":
    case "port_busy":
    case "no_bootloader":
    case "write_fails":
    case "unplug_flash":
    case "no_info":
    case "unsupported":
    case "bad_firmware_file":
      break;
    case "unknown_data":
      flashState.app = "other";
      flashState.table = ourTable.slice();
      flashState.storage = usedStorage();
      break;
    case "other_layout":
      flashState.app = "other";
      flashState.table = makeTable(2);
      flashState.storage = usedStorage();
      break;
    default:
      // An AddOne board.
      flashState.app = "addone";
      flashState.table = ourTable.slice();
      flashState.storage = usedStorage();
      flashState.version =
        options.version ??
        (scenario === "same" || ON_RELEASE.has(scenario) ? FAKE_RELEASE_VERSION : scenario === "newer" ? NEWER_VERSION : scenario === "own_firmware" ? OWN_VERSION : OLDER_VERSION);
  }
  const world = {
    chipId: "02:00:00:ad:d0:01",
    cancels: 0,
    claimed: false,
    commandsReceived: [] as string[],
    local: (scenario === "no_account_again" || scenario === "no_account_back"
      ? { day_reset: "03:00", habit_name: "Read", recipe: "weekly_goal", timezone: "Europe/Paris", weekly_target: 4 }
      : null) as Record<string, unknown> | null,
    homeNetwork: "",
    localUtc: null as number | null,
    pendingClaim: false,
    provisions: 0,
    // Its mode, reported with the claim.
    recipe: (scenario === "no_simple"
      ? { engine: 0, id: "weekly_goal" }
      : SET_UP.has(scenario)
        ? { engine: 1, id: "weekly_goal" }
        : { engine: 1, id: "simple" }) as FakeBoardRecipe,
    erased: 0,
    firmwareVersion: flashState.version,
    identityCreated: flashState.app === "addone",
    resets: 0,
    scans: 0,
    writes: 0,
  };

  // Erasing takes the account, the network and the habit with it.
  const isSetUp = () => (SET_UP.has(scenario) && world.erased === 0) || world.claimed;

  // --- The serial port -------------------------------------------------------------------
  let isOpen = false;
  let lost = false;
  let inLoader = false;
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let readable: ReadableStream<Uint8Array> | null = null;
  let writable: WritableStream<Uint8Array> | null = null;
  let rts = false;
  let bootToken = 0;
  let damagedOnce = new Set<string>();
  // Most faults happen once, so Try again shows the way out.
  const fired = new Set<string>();
  const once = (key: string) => {
    if (fired.has(key)) return false;
    fired.add(key);
    return true;
  };
  const disconnectListeners = new Set<() => void>();

  // Sends text in random chunks, sometimes with a log line from the other task.
  async function emit(text: string) {
    if (!controller || lost || inLoader) return;
    const bytes = encoder.encode(text);
    let at = 0;
    while (at < bytes.length) {
      const size = 1 + Math.floor(random() * 48);
      try {
        controller?.enqueue(bytes.slice(at, at + size));
      } catch {
        return;
      }
      at += size;
      if (speed > 0 && random() < 0.2) await wait(2);
    }
  }

  const noise = () => {
    const lines = [
      "[sync] heartbeat skipped (offline)\n",
      "[ambient] lux=12\n",
      "[wifi] station idle\n",
      "{not json at all\n",
      '{"type":"qa_event","event":"button","kind":"none","at_ms":4123}\n',
    ];
    return lines[Math.floor(random() * lines.length)];
  };

  async function boot() {
    world.resets += 1;
    bench.active = bench.button = false;
    // As the firmware: it reads commands only after it has said its version.
    answersFrom = Infinity;
    const token = ++bootToken;
    await emit("ets Jun  8 2016 00:22:57\r\n\r\nrst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)\r\n");
    await emit("configsip: 0, SPIWP:0xee\r\nmode:DIO, clock div:2\r\nload:0x3fff0030,len:1184\r\nentry 0x400805e4\r\n");
    if (flashState.app === null || flashState.table[0] !== 0xaa) {
      await emit("invalid header: 0xffffffff\r\n".repeat(3));
      return;
    }
    await wait(150);
    if (token !== bootToken) return;
    if (flashState.app === "other") {
      await emit("Hello from another sketch\r\nloop 1\r\n");
      return;
    }
    if (!world.identityCreated) {
      // First boot after a fresh install: the board creates its identity.
      world.identityCreated = true;
      flashState.storage.fill(0x00, 0, 0x60);
    }
    await emit(`AddOne firmware ${flashState.version}\r\n`);
    answersFrom = Date.now() + (options.startMs ?? 0);
    await emit(noise());
  }

  let answersFrom = 0;
  const addOneRunning = () => !inLoader && flashState.app === "addone" && !(scenario === "no_info" && world.writes > 0);

  // The bench mode (FirmwareApp::processFactoryQaCommand_), as far as the page uses it.
  const bench = { active: false, button: false, rtcSetAt: null as { epoch: number; ms: number } | null };
  function benchAnswer(cmd: string, parsed: Record<string, unknown>): Record<string, unknown> {
    const available = HAS_TEST.has(scenario) && !world.claimed && world.local === null;
    if (cmd === "qa_status") return { ok: true, result: { active: bench.active, available } };
    if (!available) return { error: "Factory QA access is unavailable on this boot.", ok: false };
    if (cmd === "qa_exit") {
      bench.active = bench.button = false;
      return { ok: true, result: { active: false } };
    }
    bench.active = true;
    const present = scenario !== "test_no_clock";
    const epoch = bench.rtcSetAt ? bench.rtcSetAt.epoch + Math.floor((Date.now() - bench.rtcSetAt.ms) / 1000) : null;
    switch (cmd) {
      case "button_test":
        bench.button = parsed.enabled !== false;
        return { ok: true, result: { enabled: bench.button } };
      case "rtc_status":
        return { ok: true, result: { lost_power: epoch === null, present, rtc_epoch: epoch } };
      case "rtc_set":
        if (!present) return { error: "RTC time could not be written.", ok: false };
        bench.rtcSetAt = { epoch: Number(parsed.epoch), ms: Date.now() };
        return { ok: true, result: { rtc_epoch: parsed.epoch } };
      case "rtc_read":
        return epoch === null ? { error: "RTC time is not available.", ok: false } : { ok: true, result: { lost_power: false, rtc_epoch: epoch } };
      default:
        return { error: "Unsupported QA command.", ok: false };
    }
  }

  async function answer(line: string) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const cmd = typeof parsed.cmd === "string" ? parsed.cmd : "";
    const id = typeof parsed.id === "string" ? parsed.id : "";
    world.commandsReceived.push(cmd);
    if (!addOneRunning()) return;
    const early = answersFrom - Date.now();
    if (early === Infinity) return;
    if (early > 0) await new Promise<void>((resolve) => setTimeout(resolve, early));
    if (cmd.startsWith("qa_") || cmd.startsWith("rtc_") || cmd === "button_test") {
      await emit(`${JSON.stringify({ cmd, id, type: "qa_response", ...benchAnswer(cmd, parsed) })}\n`);
      return;
    }
    if (!cmd.startsWith("setup_")) return;

    // The board checks the line it received (rx echo) and its own tx check.
    let received = line;
    const damage = scenario === "unreliable" || (scenario === "noisy" && !damagedOnce.has(id));
    if (damage) {
      damagedOnce.add(id);
      const at = Math.min(received.length - 2, 5 + Math.floor(random() * 10));
      received = `${received.slice(0, at)}${received[at] === "x" ? "y" : "x"}${received.slice(at + 1)}`;
    }
    const rxBytes = encoder.encode(received);
    const rx = { crc32: crc32Hex(rxBytes), len: rxBytes.length };
    await wait(20);
    await emit(noise());
    if (damage) {
      await emit(`\n${JSON.stringify({ cmd, error: "check_mismatch", id, message: "Setup command damaged in transit; send it again.", ok: false, rx, type: "setup_response" })}\n`);
      return;
    }
    const reply = (fields: Record<string, unknown>) => emit(`\n${JSON.stringify({ cmd, id, rx, type: "setup_response", ...fields })}\n`);
    const provisioning = Boolean(options.cloud) && scenario !== "old_firmware";
    if (cmd === "setup_provision" && provisioning) {
      await reply(provision(parsed));
      return;
    }
    if (cmd === "setup_local" && scenario !== "old_firmware") {
      await new Promise((resolve) => setTimeout(resolve, options.saveMs ?? 0));
      await reply(setUpLocally(parsed));
      return;
    }
    if (cmd === "setup_home" && scenario !== "old_firmware") {
      const at = world.homeNetwork ? { address: "192.168.1.23", key: "5d0a97c1e4b86f23a1d47be09c35f682" } : { address: "", key: "" };
      await reply({ ok: true, result: { network: world.homeNetwork, name: "addone-4f2a.local", ...at } });
      return;
    }
    if (cmd === "setup_scan" && provisioning) {
      await reply(await scan());
      return;
    }
    if (cmd === "setup_cancel" && provisioning) {
      const had = attempt !== null;
      if (attempt) {
        attempt = null;
        world.pendingClaim = false;
        world.cancels += 1;
      }
      await reply({ ok: true, result: { cancelled: had } });
      if (had) await afterAttempt("cancelled");
      return;
    }
    if (cmd !== "setup_info") {
      const message = cmd === "setup_scan" ? "This firmware cannot scan for Wi-Fi over USB yet." : "This firmware cannot set up Wi-Fi over USB yet. Use the AddOne app.";
      await reply({ error: "not_available", message, ok: false });
      return;
    }
    const damaged = scenario === "damaged_identity";
    const result = {
      firmware_version: flashState.version,
      hardware_profile: "addone-v1",
      hardware_uid: damaged ? "" : FAKE_UID,
      has_operating_token: isSetUp(),
      identity_env: scenario === "test_id" ? "dev" : "prod",
      identity_scheme: "hmac-sha256-v1",
      identity_state: damaged ? "error" : "ready",
      pending_claim: world.pendingClaim,
      protocol: 1,
      provisioning_state: world.pendingClaim ? "busy" : "ready",
      ready_for_tracking: isSetUp(),
      registered: false,
      // As the firmware names its states (firmware_app.cpp stateName): in
      // setup (hotspot or an attempt) until it is set up, then tracking.
      ...(scenario !== "old_firmware" && scenario !== "own_firmware"
        ? { local: world.local, rtc_present: scenario !== "no_account_no_clock", standalone: world.local !== null, time_set: world.local !== null }
        : {}),
      state: world.local ? "Tracking" : world.pendingClaim || !isSetUp() ? "SetupRecovery" : "Tracking",
      wifi_connected: false,
    };
    await emit(`\n${JSON.stringify({ cmd, id, ok: true, result, rx, type: "setup_response" })}\n`);
  }

  // --- Setup without an account (firmware/src/local_setup.cpp) ---------------------------
  function setUpLocally(parsed: Record<string, unknown>): Record<string, unknown> {
    if (scenario === "no_account_storage_failed" && once("storage_failed")) {
      return { error: "storage_failed", message: "The board could not save the setup. Try again.", ok: false };
    }
    if (scenario === "no_account_date_check" && parsed.confirm_date !== true) {
      return { error: "date_check", message: "This date is far from the board's own.", ok: false };
    }
    const { day_reset, habit_name, recipe, timezone, utc, weekly_target } = parsed;
    const goal = recipe === "weekly_goal";
    if (
      parsed.schema_version !== 1 ||
      typeof utc !== "number" ||
      typeof habit_name !== "string" ||
      habit_name.length === 0 ||
      encoder.encode(habit_name).length > 63 ||
      typeof timezone !== "string" ||
      typeof day_reset !== "string" ||
      !/^\d\d:\d\d$/.test(day_reset) ||
      !(goal || recipe === "simple") ||
      goal !== (typeof weekly_target === "number")
    ) {
      return { error: "invalid_payload", message: "The setup is not valid.", ok: false };
    }
    world.local = { day_reset, habit_name, recipe, timezone, weekly_target: goal ? weekly_target : null };
    world.localUtc = utc;
    return { ok: true, result: { keeps_time: scenario !== "no_account_no_clock", today: new Date(utc * 1000).toISOString().slice(0, 10) } };
  }

  // --- Wi-Fi scan (S5 behaviour, practice cloud only) ---------------------------------
  // What a real scan near a flat looks like: the same name from two access
  // points, an open café, a weak neighbour, and a name full of characters a
  // page must show as text.
  const NEARBY = [
    { auth_mode: "wpa2", rssi: -48, secure: true, ssid: "Home Wi-Fi" },
    { auth_mode: "wpa2", rssi: -71, secure: true, ssid: "Home Wi-Fi" },
    { auth_mode: "wpa2_wpa3", rssi: -63, secure: true, ssid: "Flat 4B" },
    { auth_mode: "open", rssi: -70, secure: false, ssid: "Corner Café" },
    { auth_mode: "wpa2", rssi: -82, secure: true, ssid: scenario === "new_board" ? "Neighbour" : "<b>Neighbour</b> & \"Co\"" },
    { auth_mode: "wpa", rssi: -88, secure: true, ssid: "Printer-Setup" },
  ];
  let scansRefused = 0;
  let lastScan: { at: number; networks: typeof NEARBY } | null = null;
  async function scan(): Promise<Record<string, unknown>> {
    const result = (networks: typeof NEARBY) => ({ ok: true, result: { networks, schema_version: 1, truncated: false } });
    if (lastScan && Date.now() - lastScan.at < 10_000 * speed) return result(lastScan.networks);
    if (scenario === "scan_late" && scansRefused === 0) {
      scansRefused += 1;
      lastScan = { at: Date.now(), networks: [] };
      return result([]);
    }
    if (scenario === "scan_never" || (scenario === "scan_late" && scansRefused === 1)) {
      scansRefused += 1;
      return { error: "scan_failed", message: "The board could not scan for Wi-Fi; try again.", ok: false };
    }
    world.scans += 1;
    await wait(2500);
    // A real board lists each name once; this one keeps the duplicate so the
    // page's own merge is exercised.
    const networks = scenario === "no_networks" ? [] : NEARBY;
    lastScan = { at: Date.now(), networks };
    return result(networks);
  }

  // --- Provisioning (S3 behaviour, practice cloud only) ------------------------------
  // The pending attempt. The Wi-Fi password is checked for shape and dropped:
  // the practice board keeps only the network name.
  let attempt: { claimToken: string; sessionId: string; ssid: string } | null = null;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const event = (fields: Record<string, unknown>) => emit(`${JSON.stringify({ type: "setup_event", ...fields })}\n`);

  function provision(parsed: Record<string, unknown>): Record<string, unknown> {
    // FirmwareApp::ProvisioningGlue::provision: busy before anything is read.
    if (scenario === "busy" && once("busy")) {
      return { error: "busy", message: "The board is busy right now. Try again in a minute.", ok: false };
    }
    const { claim_token: token, onboarding_session_id: sessionId, wifi_password: password, wifi_ssid: ssid } = parsed;
    const ssidBytes = typeof ssid === "string" ? encoder.encode(ssid).length : 0;
    if (
      parsed.schema_version !== 1 ||
      typeof token !== "string" ||
      token.length === 0 ||
      token.length > 256 ||
      typeof sessionId !== "string" ||
      !UUID.test(sessionId) ||
      typeof password !== "string" ||
      encoder.encode(password).length > 63 ||
      ssidBytes === 0 ||
      ssidBytes > 32
    ) {
      return { error: "invalid_payload", message: "The setup details are not valid.", ok: false };
    }
    // The same command again (after a resend or a reboot): nothing restarts.
    if (attempt && attempt.sessionId === sessionId && attempt.claimToken === token && attempt.ssid === ssid) {
      return { ok: true, result: { accepted: true, message: "Provisioning accepted.", next_step: "connect_to_cloud" } };
    }
    if (scenario === "storage_failed" && once("storage_failed")) {
      return { error: "storage_failed", message: "The board could not save the setup. Try again.", ok: false };
    }
    // A USB request replaces any pending attempt (design 2.5).
    const next = { claimToken: token, sessionId, ssid: ssid as string };
    attempt = next;
    world.provisions += 1;
    world.pendingClaim = true;
    void runAttempt(next);
    return { ok: true, result: { accepted: true, message: "Provisioning accepted.", next_step: "connect_to_cloud" } };
  }

  // What a real board sends once an attempt ended (ProvisioningCore::revert_):
  // back on its saved network, or, with none (a new board), the hotspot.
  const hasSavedNetwork = () => isSetUp();
  async function afterAttempt(reason: string, wifiReason?: number) {
    const extra = wifiReason ? { wifi_reason: wifiReason } : {};
    if (hasSavedNetwork()) await event({ event: "reverted", reason, ...extra });
    else await event({ event: "hotspot_reopened", reason: "no_network", ...extra });
  }

  // The event lines a real board sends, per scenario (printed by
  // ADDONE_PRINT_EVENTS=1 bash firmware/test/host/run.sh). The waits are
  // short: a real board's not-found and claim deadlines are 20 minutes.
  async function runAttempt(current: { claimToken: string; sessionId: string; ssid: string }) {
    const alive = () => attempt === current;
    const end = async (failure: Record<string, unknown>, revertReason: string, wifiReason?: number) => {
      attempt = null;
      world.pendingClaim = false;
      await event(failure);
      await afterAttempt(revertReason, wifiReason);
    };
    await wait(300);
    if (!alive()) return;
    await event({ event: "wifi_connecting" });
    if ((scenario === "wrong_password" || scenario === "wrong_password_saved") && once("wrong_password")) {
      // Three handshake failures in a row, then one final line; nothing before it.
      await wait(1500);
      if (alive()) {
        await end({ event: "wifi_failed", final: true, message: "The router refused the password.", reason: "wrong_password", wifi_reason: 15 }, "wrong_password", 15);
      }
      return;
    }
    if (scenario === "not_found" && once("not_found")) {
      // About every 60 s on a real board, with no reason: not final.
      for (let i = 0; i < 5; i += 1) {
        await wait(1200);
        if (!alive()) return;
        await event({ event: "wifi_failed", final: false, message: "Network not found.", wifi_reason: 201 });
      }
      await wait(1200);
      if (alive()) {
        await end({ event: "wifi_failed", final: true, message: "The board could not join the network in 20 minutes.", reason: "deadline", wifi_reason: 201 }, "deadline", 201);
      }
      return;
    }
    if (scenario === "late_join") {
      for (let i = 0; i < 2; i += 1) {
        await wait(3000);
        if (alive()) await event({ event: "wifi_failed", final: false, message: "Network not found.", wifi_reason: 201 });
      }
      await wait(6000);
      options.cloud?.redeem({ claimToken: current.claimToken, hardwareUid: FAKE_UID, recipe: world.recipe, sessionId: current.sessionId });
      return;
    }
    if (scenario === "cancel") {
      // Still joining, until setup_cancel arrives.
      while (alive() && !lost) await wait(1500);
      return;
    }
    await wait(1000);
    if (!alive()) return;
    if (current.claimToken === "addone-home-network") {
      // Not a password anyone has: the practice page can show the error too.
      const refused = scenario === "no_account_wrong_password" && once("wrong_password");
      attempt = null;
      world.pendingClaim = false;
      if (refused) {
        await event({ event: "wifi_failed", final: true, message: "The router refused the password.", reason: "wrong_password", wifi_reason: 15 });
        await event({ event: "hotspot_reopened", reason: "wrong_password" });
        return;
      }
      await event({ event: "wifi_connected" });
      world.homeNetwork = current.ssid;
      await event({ event: "claimed" });
      return;
    }
    await event({ event: "wifi_connected" });
    if (scenario === "board_stopped" && once("board_stopped")) {
      // Cancelled from elsewhere (the hotspot, a reset): no failure line first.
      await wait(800);
      if (!alive()) return;
      attempt = null;
      world.pendingClaim = false;
      await afterAttempt("cancelled");
      return;
    }
    if (scenario === "claim_deadline" && once("claim_deadline")) {
      for (let i = 0; i < 4; i += 1) {
        await wait(700);
        if (!alive()) return;
        await event({ event: "claim_retry" });
      }
      await wait(700);
      if (alive()) await end({ event: "claim_failed", final: true, message: "AddOne did not confirm the board within 20 minutes.", reason: "claim_failed" }, "deadline");
      return;
    }
    if (scenario === "unplug_provision" && once("unplug_provision")) {
      await wait(400);
      lose();
      // On its own power the board carries on; nothing reaches the page now.
      await wait(2500);
    }
    for (let tries = 0; tries < 20 && alive(); tries += 1) {
      await wait(700);
      if (!alive()) return;
      const answer = options.cloud?.redeem({ claimToken: current.claimToken, hardwareUid: FAKE_UID, recipe: world.recipe, sessionId: current.sessionId });
      if (!answer) return;
      if (answer.kind === "claimed") {
        attempt = null;
        world.pendingClaim = false;
        world.claimed = true;
        await event({ event: "claimed" });
        return;
      }
      if (answer.kind === "failed") {
        // The board's own text for the server's reason, never the server's.
        await end({ event: "claim_failed", final: true, message: boardRefusalMessage(answer.reason), reason: "claim_refused" }, "claim_refused");
        return;
      }
      await event({ event: "claim_retry", ...(answer.reason ? { reason: answer.reason } : {}) });
    }
  }

  const port: FakeSerialPort = {
    get isOpen() {
      return isOpen;
    },
    get readable() {
      return readable;
    },
    get writable() {
      return writable;
    },
    addEventListener(_type, listener) {
      disconnectListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      disconnectListeners.delete(listener);
    },
    async close() {
      if (!isOpen) return;
      isOpen = false;
      try {
        controller?.close();
      } catch {
        // already errored
      }
      controller = null;
      readable = null;
      writable = null;
    },
    async open() {
      if (lost) throw domError("NetworkError", "Failed to open serial port.");
      if (scenario === "port_busy" && once("port_busy")) throw domError("NetworkError", "Failed to open serial port.");
      if (isOpen) throw domError("InvalidStateError", "The port is already open.");
      isOpen = true;
      readable = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      });
      let pending = "";
      writable = new WritableStream<Uint8Array>({
        write(chunk) {
          if (lost) throw lostError();
          pending += decoder.decode(chunk);
          let newline = pending.indexOf("\n");
          while (newline >= 0) {
            const line = pending.slice(0, newline);
            pending = pending.slice(newline + 1);
            void answer(line);
            newline = pending.indexOf("\n");
          }
        },
      });
      if (scenario === "reset_on_open") void boot();
    },
    async setSignals(signals) {
      if (lost) throw lostError();
      if (signals.requestToSend === true) rts = true;
      if (signals.requestToSend === false && rts) {
        rts = false;
        void boot();
      }
    },
  };

  // --- The bootloader ----------------------------------------------------------------------
  async function openLoader(target: SerialPortLike): Promise<EspLoader> {
    if (target !== port) throw new Error("Unknown port.");
    if (lost) throw lostError();
    await port.open({ baudRate: 115200 });
    inLoader = true;
    await wait(300);
    if (scenario === "no_bootloader" && once("no_bootloader")) {
      inLoader = false;
      await port.close();
      throw new Error("Failed to connect with the device");
    }
    let reads = 0;
    const check = () => {
      if (lost) throw lostError();
    };
    return {
      async eraseFlash() {
        check();
        await wait(900);
        check();
        world.erased += 1;
        world.claimed = false;
        world.local = null;
        flashState.app = null;
        flashState.version = null;
        flashState.table = new Uint8Array(0xc00).fill(0xff);
        flashState.storage = new Uint8Array(0x5000).fill(0xff);
        world.identityCreated = false;
      },
      async chipId() {
        check();
        return world.chipId;
      },
      async readFlash(offset, size) {
        check();
        reads += 1;
        await wait(120);
        if (scenario === "unplug_probe" && reads === 2 && once("unplug_probe")) {
          lose();
          throw lostError();
        }
        if (scenario === "read_fails" && reads === 2 && once("read_fails")) throw new Error("Timeout waiting for flash data");
        check();
        if (offset === 0x8000) return flashState.table.slice(0, size);
        if (offset === 0x9000) return flashState.storage.slice(0, size);
        return new Uint8Array(size).fill(0xff);
      },
      async resetAndClose() {
        inLoader = false;
        if (lost) return;
        await port.close();
        // The chip runs its app after the reset; the adapter reopens the port.
        void boot();
      },
      async writeFlash(list, settings: FlashSettings, onProgress) {
        check();
        if (settings.flashMode !== "dio" || settings.flashSize !== "4MB") throw new Error("Unexpected flash settings");
        const total = list.reduce((sum, part) => sum + part.data.length, 0);
        let written = 0;
        world.writes += 1;
        // Real data would leave the app half written: mark it gone first.
        flashState.app = null;
        for (const part of list) {
          const step = 0x4000;
          for (let at = 0; at < part.data.length; at += step) {
            await wait(70);
            check();
            written += Math.min(step, part.data.length - at);
            if ((scenario === "write_fails" || scenario === "write_fails_update") && written > total * 0.6 && once("write_fails")) throw new Error("Failed to write compressed data to flash");
            if (scenario === "unplug_flash" && written > total * 0.4 && once("unplug_flash")) {
              lose();
              throw lostError();
            }
            onProgress(written);
          }
          if (part.offset === 0x8000) flashState.table = (() => {
            const table = new Uint8Array(0xc00).fill(0xff);
            table.set(part.data.slice(0, 0xc00));
            return table;
          })();
        }
        flashState.app = "addone";
        flashState.version = release.version;
        world.firmwareVersion = release.version;
      },
    };
  }

  function lose() {
    if (lost) return;
    lost = true;
    isOpen = false;
    try {
      controller?.error(lostError());
    } catch {
      // closed already
    }
    controller = null;
    for (const listener of [...disconnectListeners]) listener();
  }

  return {
    async fetchPart(part) {
      await wait(40);
      const data = partData[part.name].slice();
      if (scenario === "bad_firmware_file" && part.name === "firmware") data[100] ^= 0xff;
      return data;
    },
    openLoader,
    port,
    pressButton() {
      if (bench.active && bench.button) void emit(`${JSON.stringify({ at_ms: 5000, event: "button", kind: "short_press", type: "qa_event" })}\n`);
    },
    release,
    async requestPort() {
      await wait(400);
      if (scenario === "no_port" && once("no_port")) throw domError("NotFoundError", "No port selected by the user.");
      if (scenario === "blocked" && once("blocked")) throw domError("SecurityError", "Access to the feature \"serial\" is disallowed by permissions policy.");
      if (lost) {
        // A plugged-back board: same chip, new port object in a real browser.
        lost = false;
        damagedOnce = new Set();
      }
      return port;
    },
    scenario,
    world,
    unplug: lose,
  };
}
