// Small rules of the setup page that need no DOM, kept here so node tests
// can check them (main.ts only wires them to elements).

import { STARTUP_MARK_PIXELS } from "../../../lib/startup-mark";
import { compareFirmwareVersions } from "../../../lib/setup/firmware-plan";
import { validateWifiEntry, wifiEntryField, wifiEntryMessage } from "../../../lib/setup/machine";
import type { ScannedNetwork } from "../../../lib/setup/types";

const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname);
}

type PageLike = { documentElement?: { dataset?: { practice?: string } } };

// The practice copy (build.mjs --practice) is a page of its own that only ever
// shows the practice board. The build marks it; no address can.
export function isPracticeCopy(page: PageLike | undefined): boolean {
  return page?.documentElement?.dataset?.practice === "yes";
}

// Everywhere else the practice board and cloud load only on a local development
// host, and only when asked for: the real setup page never fetches them.
export function practiceRequested(search: string, hostname: string, page?: PageLike): boolean {
  return isPracticeCopy(page) || (new URLSearchParams(search).get("fake") === "board" && isLocalHost(hostname));
}

// The practice modules call this first: in a browser off a local host they
// refuse to run on any page but the practice copy (node tests have no location and pass).
export function assertPracticeHost(where: { document?: PageLike; location?: { hostname?: string } } = globalThis as never): void {
  if (isPracticeCopy(where.document)) return;
  const hostname = where.location?.hostname;
  if (typeof hostname === "string" && !isLocalHost(hostname)) {
    throw new Error("The practice board runs only on a local development host.");
  }
}

// Reads a secret field and empties it at once, so the value lives only in
// the caller's variable for as long as it needs it.
export function takeFieldValue(field: { value: string }): string {
  const value = field.value;
  field.value = "";
  return value;
}

export type WifiFormCheck =
  | { ok: true; ssid: string }
  | { field: "ssid" | "password"; message: string; ok: false; ssid: string };

// As the app: a typed name is trimmed, the password checked as typed. A name
// picked from the board's list is used exactly as the board saw it (`picked`).
// The same rules the machine applies; checked here first so the page can
// point at the field instead of redrawing the step.
export function checkWifiForm(ssidRaw: string, password: string, options: { picked?: boolean } = {}): WifiFormCheck {
  const ssid = options.picked ? ssidRaw : ssidRaw.trim();
  const error = validateWifiEntry(ssid, password);
  if (!error) return { ok: true, ssid };
  return { field: wifiEntryField(error, ssid), message: wifiEntryMessage(error), ok: false, ssid };
}

// States where leaving the page would cut the board off mid-step: writing
// firmware, or the Wi-Fi details sent and the board still at work. Also the
// habit step: until it is done the app does not show the new board (the page
// offers the step again after sign-in, but leaving is still worth a question).
const HOLDING: ReadonlySet<string> = new Set(["flashing", "sending", "waiting_for_board", "checking_days", "naming", "saving_habit", "finalizing"]);

export function holdsPage(stateName: string): boolean {
  return HOLDING.has(stateName);
}

// --- The Wi-Fi pick list ------------------------------------------------------------

// The board resends its last list for this long after a scan
// (SerialSetup::kScanCooldownMs): "Scan again" waits it out.
export const SCAN_COOLDOWN_MS = 10_000;

export type SignalLevel = 1 | 2 | 3 | 4;

export interface NetworkRow {
  level: SignalLevel;
  rssi: number;
  secure: boolean;
  // Exactly as the board reported it; shown as text only, never as markup.
  ssid: string;
}

// Four steps, as a phone shows Wi-Fi bars.
export function signalLevel(rssi: number): SignalLevel {
  if (rssi >= -55) return 4;
  if (rssi >= -67) return 3;
  if (rssi >= -78) return 2;
  return 1;
}

export function signalWords(level: SignalLevel): string {
  return level === 4 ? "Strong signal" : level === 3 ? "Good signal" : level === 2 ? "Fair signal" : "Weak signal";
}

// The rows to offer: one per name (its strongest sighting), strongest first,
// names the board could not take left out (empty, over 32 bytes, control
// characters: validateWifiEntry's name rules).
export function networkRows(networks: readonly ScannedNetwork[]): NetworkRow[] {
  const byName = new Map<string, NetworkRow>();
  for (const network of networks) {
    if (typeof network?.ssid !== "string" || typeof network.rssi !== "number" || !Number.isFinite(network.rssi)) continue;
    const error = validateWifiEntry(network.ssid, "");
    if (error === "ssid_missing" || error === "ssid_too_long" || error === "control_character") continue;
    // A name that was not valid UTF-8 arrives with U+FFFD in it; sending it
    // back would send different bytes, and the join would fail. It can be typed.
    if (network.ssid.includes("\uFFFD")) continue;
    const known = byName.get(network.ssid);
    if (known && known.rssi >= network.rssi) continue;
    byName.set(network.ssid, { level: signalLevel(network.rssi), rssi: network.rssi, secure: network.secure === true, ssid: network.ssid });
  }
  return [...byName.values()].sort((a, b) => b.rssi - a.rssi || (a.ssid < b.ssid ? -1 : a.ssid > b.ssid ? 1 : 0));
}

// How long "Scan again" still waits, counted from when the last list arrived.
export function rescanWaitMs(listArrivedAt: number | null, now: number): number {
  if (listArrivedAt === null) return 0;
  return Math.max(0, listArrivedAt + SCAN_COOLDOWN_MS - now);
}

// --- The Wi-Fi form ------------------------------------------------------------------

// The line under the password: it follows the network picked from the list
// (null: none picked, or the name is typed).
export function passwordHintFor(picked: { secure: boolean } | null): string {
  if (!picked) return "Leave it empty for an open network.";
  return picked.secure ? "The password of this network." : "This network is open: leave the password empty.";
}

// Where a Wi-Fi form error goes: right under what it is about.
export type WifiErrorPlace = "list" | "name" | "password";

export function wifiErrorPlace(field: "ssid" | "password" | null, nameFieldOpen: boolean): WifiErrorPlace {
  if (field === "password") return "password";
  return nameFieldOpen ? "name" : "list";
}

// --- The start page ------------------------------------------------------------------

export type StartNote = "android" | "cancelled" | "narrow";

// The notes above the start page's main line. Android gets its own note, not
// the narrow-screen one too (that points phones at the iPhone app).
export function startNotes(options: { android: boolean; cancelled: boolean }): StartNote[] {
  const notes: StartNote[] = [];
  if (options.cancelled) notes.push("cancelled");
  notes.push(options.android ? "android" : "narrow");
  return notes;
}

// --- The step bar --------------------------------------------------------------------

export type StepLabel = "Connect" | "Check" | "Install" | "Test" | "Account" | "Sign in" | "Wi-Fi" | "Habit" | "Done";

export interface StepFacts {
  flow: "onboarding" | "recovery";
  habit: unknown;
  // No board in this visit: only the habit of one already in the account.
  noBoard?: boolean;
  // Signing in is a step of this visit (not for a person who came signed in).
  signInStep?: boolean;
  // A new board tests its button and clock.
  test?: boolean;
  usbUnavailable: boolean;
  // With an account or without, the first step: "open" until that is settled. Null: not asked here.
  account?: "open" | "settled" | null;
  // Setup without an account: no sign-in, and a Wi-Fi step that can be skipped.
  withoutAccount?: boolean;
}

// Whether the step list is the one without an account: once the person picks
// that, or when this copy of the page has no sign-in at all.
const ACCOUNT_STATES: ReadonlySet<string> = new Set(["signing_in", "checking_account", "creating_session", "binding", "choosing_wifi", "sending", "waiting_for_board", "checking_claim", "checking_days", "naming", "saving_habit", "finalizing"]);

const LOCAL_STATES: ReadonlySet<string> = new Set(["local_setup", "sending_local", "checking_home", "home_wifi", "joining_home"]);

export function withoutAccount(stateName: string, facts: { hasSignIn: boolean; localDone: boolean; signedIn: boolean; way?: "account" | "local" | null }): boolean {
  if (ACCOUNT_STATES.has(stateName)) return false;
  if (stateName === "done") return facts.localDone;
  return !facts.hasSignIn || facts.way === "local" || LOCAL_STATES.has(stateName);
}

const NAMING_STEP_STATES: ReadonlySet<string> = new Set(["checking_days", "naming", "saving_habit", "finalizing"]);
// A set-up board is a Wi-Fi change only once the account has taken it
// (a board of another account fails before this and is set up as new).
const ACCOUNT_TOOK_BOARD: ReadonlySet<string> = new Set(["binding", "choosing_wifi", "sending", "waiting_for_board", "checking_claim", "done"]);

// Where the question "with the app or without" stands. Signing in belongs to it, as long
// as no board is connected.
export function accountStep(stateName: string, facts: { connected: boolean; hasSignIn: boolean; usbUnavailable: boolean; way: "account" | "local" | null }): "open" | "settled" | null {
  if (!facts.hasSignIn || facts.usbUnavailable) return null;
  if (facts.way === null) return stateName === "choose_path" ? "open" : null;
  if (facts.connected || stateName === "choose_path") return "settled";
  // Naming the habit of a board that waits in the account is a visit of its own.
  return stateName === "signing_in" || stateName === "checking_account" ? "open" : null;
}

// States where the page or the board works and the person only waits.
const WORKING: ReadonlySet<string> = new Set(["probing", "flashing", "reading_board", "sending_local", "checking_home", "joining_home", "creating_session", "binding", "sending", "waiting_for_board", "checking_claim", "checking_account", "saving_habit", "finalizing"]);

export function isWorking(stateName: string): boolean {
  return WORKING.has(stateName);
}

// A new board has a habit step; a Wi-Fi change of a board in the account does not.
export function stepsFor(stateName: string, facts: StepFacts): StepLabel[] {
  const naming = NAMING_STEP_STATES.has(stateName) || facts.habit !== null;
  const test: StepLabel[] = facts.test ? ["Test"] : [];
  const signIn: StepLabel[] = facts.signInStep === false ? [] : ["Sign in"];
  // Without a board only the habit of one already claimed can be done.
  if (facts.usbUnavailable || facts.noBoard) return [...signIn, "Habit", "Done"];
  const account: StepLabel[] = facts.account ? ["Account"] : [];
  if (facts.withoutAccount) return [...account, "Connect", "Check", "Install", ...test, "Habit", "Wi-Fi", "Done"];
  const steps: StepLabel[] = [...account, "Connect", "Check", "Install", ...test, ...(facts.account === "open" ? [] : signIn), "Wi-Fi"];
  const wifiChange = facts.flow === "recovery" && ACCOUNT_TOOK_BOARD.has(stateName);
  if (!wifiChange || naming) steps.push("Habit");
  steps.push("Done");
  return steps;
}

export function stepLabel(stateName: string): StepLabel {
  switch (stateName) {
    case "choose_path":
    case "connecting":
      return "Connect";
    case "probing":
    case "plan_ready":
      return "Check";
    case "flashing":
    case "reading_board":
      return "Install";
    case "testing":
      return "Test";
    case "signing_in":
    case "checking_account":
      return "Sign in";
    case "creating_session":
    case "binding":
    case "choosing_wifi":
    case "sending":
    case "waiting_for_board":
    case "checking_claim":
    case "checking_home":
    case "home_wifi":
    case "joining_home":
      return "Wi-Fi";
    case "local_setup":
    case "sending_local":
    case "checking_days":
    case "naming":
    case "saving_habit":
    case "finalizing":
      return "Habit";
    default:
      return "Done";
  }
}

export interface StepItem {
  label: StepLabel;
  mark: "done" | "current" | "todo";
}

export interface StepBar {
  items: StepItem[];
  // What a failure after this screen keeps showing.
  labels: StepLabel[];
  step: StepLabel | null;
}

// The bar for a screen. A failure keeps the bar of the step it happened on,
// unchanged.
export function stepBar(stateName: string, facts: StepFacts, previous: { labels: StepLabel[] | null; step: StepLabel }): StepBar {
  if (stateName === "unsupported_browser") return { items: [], labels: previous.labels ?? [], step: null };
  const failed = stateName === "failed";
  const labels = failed && previous.labels ? previous.labels : stepsFor(stateName, facts);
  const own = facts.account === "open" ? "Account" : stepLabel(stateName);
  // Checking the account of a person who came signed in is part of adding the board.
  const step = failed ? previous.step : own === "Sign in" && facts.signInStep === false ? "Wi-Fi" : own;
  const active = labels.indexOf(step);
  if (active < 0) return { items: [], labels, step: null };
  const items = labels.map((label, index): StepItem => ({
    label,
    mark: index === active ? "current" : index < active ? "done" : "todo",
  }));
  return { items, labels, step };
}

// --- The board on the page ----------------------------------------------------------
//
// The drawing takes part in every step, and never passes off its own light for
// the board's. `by` says whose lights they are: "board" where the page knows
// them (from what the board reported over USB, the step it is in, or its days
// as the account has them), "page" where they show the setup itself (the check,
// the install, what the habit means). The caption says which.
// Firmware sources: board_renderer.cpp (renderRecoveryState, renderTimeErrorState,
// kStartupCheckPixels), firmware_app.cpp (tickSetupRecovery_, onAttemptAccepted_,
// applyProvisioningOutcome_). The table is in web/setup/README.md.

export const BOARD_ROWS = 8;
export const BOARD_COLUMNS = 21;

// The board's colours (board_renderer.cpp; the days: constants/palettes.ts
// "classic", the colours of a new board), by what they mean on it.
export const LED_RGB = {
  alert: "#e46e58", // kTimeErrorColor
  corner: "#3cd6d7", // the four corners of a board waiting for setup
  day: "#ffffff",
  goal: "#4dff00",
  joined: "#78e08a", // kRecoverySuccessColor
  mark: "#f2f4f7", // kOnboardingLogoColor
  missed: "#ff2d00",
  setup: "#4692ff", // kRecoveryCenterColor
  start_1: "#ff3296", // kStartupCheckPixels, in the order they come on
  start_2: "#32ffc8",
  start_3: "#c8ff32",
  start_4: "#ff9632",
  wifi_on: "#8fd36a", // kWifiConnectedColor
  wifi_waiting: "#c7904a", // kWifiReadyColor
} as const;

export type LedColor = keyof typeof LED_RGB;

export interface BoardPixel {
  col: number;
  // By name, or the board's own palette as "#rrggbb".
  color: LedColor | `#${string}`;
  // How bright, 1 to 255. Without it: fully on.
  level?: number;
  // This light fades up and down.
  pulse?: boolean;
  row: number;
}

// What the caption under the drawing says.
export type BoardCaption =
  | "not_connected"
  | "unplugged"
  | "checking"
  | "unknown"
  | "empty"
  | "installing"
  | "starting"
  | "testing"
  | "setup"
  | "joining"
  | "joined"
  | "no_days"
  | "keeps_days"
  | "days"
  | "time"
  | "press"
  | "today_done"
  | "stopped";

export interface BoardPicture {
  by: "board" | "page";
  caption: BoardCaption;
  // "start" is the board's own start, once: one light after the other, then off.
  motion?: "start";
  pixels: BoardPixel[];
}

export interface BoardFacts {
  boardEvent: { event: string } | null;
  // The saved days came back to the board.
  daysRestored?: boolean;
  flow: "onboarding" | "recovery";
  // What is picked on the habit form, or was saved; null target: Simple.
  habit?: { weeklyTarget: number | null } | null;
  // What the board answered to setup_info (its firmware state and Wi-Fi).
  info: { firmware_version?: string | null; ready_for_tracking?: boolean; standalone?: boolean; state?: string | null; wifi_connected?: boolean } | null;
  // The cable came out while the board was joining.
  linkLost: boolean;
  // The board's days as the account has them (live-board.ts); null: not known.
  live?: BoardPixel[] | null;
  namingResumed: boolean;
  // The habit step is for the board that is plugged in.
  namingThisBoard: boolean;
  plan: { erasePreTicked: boolean; kind: string } | null;
  // The habit step ended on a refusal (not_owner, session_gone).
  refused: boolean;
  usbUnavailable: boolean;
  // The Wi-Fi details went to the board in this visit (it was claimed here).
  wifiSent: boolean;
}

const CENTRE = { col: Math.floor(BOARD_COLUMNS / 2), row: Math.floor(BOARD_ROWS / 2) };
const UNKNOWN: BoardPicture = { by: "page", caption: "unknown", pixels: [] };

// The AddOne mark: the four lights a board starts with (lib/startup-mark.ts).
function mark(colors: readonly LedColor[]): BoardPixel[] {
  return STARTUP_MARK_PIXELS.map(([row, col], index) => ({ col, color: colors[index % colors.length], row }));
}

const NOT_CONNECTED: BoardPicture = { by: "page", caption: "not_connected", pixels: [] };

// The time error screen: an exclamation mark and a small Wi-Fi sign
// (renderTimeErrorState). The three hotspot lights it may add are left out:
// the page cannot know whether the hotspot is open.
function timeErrorPixels(wifiConnected: boolean): BoardPixel[] {
  const pixels: BoardPixel[] = [];
  for (let row = 1; row <= 4; row += 1) pixels.push({ col: 10, color: "alert", row });
  pixels.push({ col: 10, color: "alert", row: 6 }, { col: 9, color: "alert", row: 4 }, { col: 11, color: "alert", row: 4 });
  const wifi: LedColor = wifiConnected ? "wifi_on" : "wifi_waiting";
  for (const [row, col] of [[1, 15], [2, 14], [2, 16], [3, 13], [3, 17], [4, 15]]) pixels.push({ col, color: wifi, row });
  return pixels;
}

// A board with days of its own: they come from the account, when it has them.
function ownDays(facts: BoardFacts): BoardPicture {
  if (facts.live) return { by: "board", caption: "days", pixels: facts.live };
  return { by: "page", caption: "keeps_days", pixels: [] };
}

// A board waiting for setup: a blue light in the middle, and one in each corner
// until it was first sent a Wi-Fi. setup_info does not report the corners; the
// page has just restarted the board, and that is when they are on.
function waitingPixels(facts: BoardFacts): BoardPixel[] {
  const middle: BoardPixel = { ...CENTRE, color: "setup" };
  if (facts.info?.ready_for_tracking !== false || facts.wifiSent || facts.boardEvent) return [middle];
  const [bottom, right] = [BOARD_ROWS - 1, BOARD_COLUMNS - 1];
  return [middle, ...[[0, 0], [0, right], [bottom, 0], [bottom, right]].map(([row, col]): BoardPixel => ({ col, color: "corner", row }))];
}

// What a board shows that the page has read but not yet asked to do anything,
// from the firmware state it reported.
function fromInfo(facts: BoardFacts): BoardPicture {
  if (facts.usbUnavailable || !facts.info) return NOT_CONNECTED;
  switch (facts.info.state) {
    case "SetupRecovery":
      return { by: "board", caption: "setup", pixels: waitingPixels(facts) };
    case "TimeInvalid":
      return { by: "board", caption: "time", pixels: timeErrorPixels(facts.info.wifi_connected === true) };
    case "Tracking":
    case "Reward":
    case "FriendCelebration":
      return ownDays(facts);
    default:
      return UNKNOWN;
  }
}

// A board that has just been claimed shows its habit grid. A board that was
// never set up (or was reset or erased) has no days, so every light is off.
function afterClaim(facts: BoardFacts): BoardPicture {
  if (facts.usbUnavailable) return NOT_CONNECTED;
  if (facts.linkLost) return { by: "page", caption: "unplugged", pixels: [] };
  if (hasOwnDays(facts)) return ownDays(facts);
  return { by: "board", caption: "no_days", pixels: [] };
}

function hasOwnDays(facts: BoardFacts): boolean {
  return facts.daysRestored === true || facts.flow === "recovery" || facts.info?.standalone === true || facts.info?.ready_for_tracking !== false;
}

// A new board with its habit: all off until the button is pressed. Today's light
// comes on here once the account hears of it.
function firstDay(facts: BoardFacts): BoardPicture {
  if (facts.live && facts.live.length > 0) return { by: "board", caption: "today_done", pixels: facts.live };
  return { by: "page", caption: "press", pixels: [] };
}

// The firmware does this (CredentialsReceived), but no event says so: the page's own.
const JOINING: BoardPicture = { by: "page", caption: "joining", pixels: [{ ...CENTRE, color: "setup", pulse: true }] };

// The person holds the real board next to this drawing. Whatever moves here and not there reads as
// a board that doesn't respond, so the drawing lights only what the firmware lights in that step.
export function boardPicture(stateName: string, facts: BoardFacts): BoardPicture {
  switch (stateName) {
    case "choose_path":
    case "unsupported_browser":
    case "connecting":
      return NOT_CONNECTED;
    case "probing":
      return { by: "page", caption: "checking", pixels: [] };
    case "plan_ready":
      if (facts.live) return ownDays(facts);
      // Nothing on the chip drives its lights.
      if (facts.plan?.kind === "install" && facts.plan.erasePreTicked) return { by: "board", caption: "empty", pixels: [] };
      return UNKNOWN;
    case "flashing":
      // The board shows nothing of it, so neither does the drawing. The bar shows the progress.
      return { by: "page", caption: "installing", pixels: [] };
    case "reading_board":
      return { by: "board", caption: "starting", motion: "start", pixels: mark(["start_1", "start_2", "start_3", "start_4"]) };
    case "testing":
      return { by: "board", caption: "testing", pixels: [] };
    case "signing_in":
    case "checking_account":
    case "creating_session":
    case "binding":
    case "choosing_wifi":
    case "sending":
      return fromInfo(facts);
    case "checking_claim":
    case "waiting_for_board": {
      if (facts.linkLost) return { by: "page", caption: "unplugged", pixels: [] };
      // On the network it asks the server. From 2.1.0 the light is green then; before, it
      // stands still in blue and turns green only if it has to ask again.
      const event = facts.boardEvent?.event;
      const turnsGreen = (compareFirmwareVersions(facts.info?.firmware_version, "2.1.0") ?? -1) >= 0;
      if (event === "wifi_connected" && !turnsGreen) return { by: "page", caption: "joined", pixels: [{ ...CENTRE, color: "setup" }] };
      if (event === "wifi_connected" || event === "claim_retry") return { by: "board", caption: "joined", pixels: [{ ...CENTRE, color: "joined" }] };
      // Trying the network: the middle light pulses blue (CredentialsReceived).
      return JOINING;
    }
    case "local_setup":
    case "sending_local":
      return fromInfo(facts);
    case "naming":
    case "saving_habit":
    case "finalizing":
    case "checking_days":
      // A board finished from the account that is not the one plugged in:
      // the plugged-in board has not been touched yet.
      if (facts.namingResumed && !facts.wifiSent && !facts.namingThisBoard) return fromInfo(facts);
      if (facts.namingResumed && !facts.wifiSent) return facts.usbUnavailable ? NOT_CONNECTED : ownDays(facts);
      return afterClaim(facts);
    case "checking_home":
    case "home_wifi":
      return afterClaim(facts);
    case "joining_home":
      return JOINING;
    case "done":
      if (facts.refused) return facts.usbUnavailable ? NOT_CONNECTED : UNKNOWN;
      if (facts.habit && !(facts.info && hasOwnDays(facts))) return firstDay(facts);
      return afterClaim(facts);
    default:
      // failed and anything else.
      return facts.info || facts.plan ? { by: "page", caption: "stopped", pixels: [] } : NOT_CONNECTED;
  }
}

// --- The step list's status texts ---------------------------------------------------

export interface StepStatusFacts {
  // The board's version as the probe found it (null: not AddOne or unknown).
  foundVersion: string | null;
  // The page still asks who sees the board.
  asking?: boolean;
  flashed: boolean;
  habitName: string | null;
  linkLost: boolean;
  plan: { addOneSeen: boolean; erasePreTicked: boolean; kind: string } | null;
  // The network the board was given in this visit (the user's text).
  ssid: string | null;
  // The button and clock both passed. Null: not tested.
  testPassed?: boolean | null;
  way?: "account" | "local" | null;
  // Setup without an account that ended on no Wi-Fi.
  wifiSkipped?: boolean;
}

export type StepStatusKey =
  | "waiting"
  | "choosing"
  | "on_usb"
  | "unplugged"
  | "checking"
  | "found_version"
  | "found_empty"
  | "found_addone"
  | "found_other"
  | "writing"
  | "restarting"
  | "installed"
  | "up_to_date"
  | "testing"
  | "test_passed"
  | "with_app"
  | "no_account"
  | "your_email"
  | "signed_in"
  | "linking"
  | "picking"
  | "sending"
  | "joining"
  | "on_wifi"
  | "skipped"
  | "naming"
  | "named"
  | "saving"
  | "all_done"
  | "one_question"
  | "stopped";

// What the step list says next to a step: a short key (words in copy.ts) and,
// where the text is the board's or the user's own (a version, a network, a
// habit name), that text. Steps still to come say nothing.
export function stepStatus(label: StepLabel, mark: StepItem["mark"], stateName: string, facts: StepStatusFacts): { key: StepStatusKey; text: string | null } | null {
  if (mark === "todo") return null;
  if (mark === "current" && stateName === "failed") return { key: "stopped", text: null };
  const found = (): { key: StepStatusKey; text: string | null } => {
    if (facts.foundVersion) return { key: "found_version", text: facts.foundVersion };
    if (facts.plan?.kind === "install" && facts.plan.erasePreTicked) return { key: "found_empty", text: null };
    if (facts.plan?.addOneSeen) return { key: "found_addone", text: null };
    return { key: "found_other", text: null };
  };
  switch (label) {
    case "Connect":
      if (mark === "current") return { key: stateName === "connecting" ? "choosing" : "waiting", text: null };
      return { key: facts.linkLost ? "unplugged" : "on_usb", text: null };
    case "Check":
      if (mark === "current" && stateName === "probing") return { key: "checking", text: null };
      return facts.plan ? found() : { key: "checking", text: null };
    case "Install":
      if (mark === "current") return { key: stateName === "reading_board" ? "restarting" : "writing", text: null };
      return { key: facts.flashed ? "installed" : "up_to_date", text: null };
    case "Test":
      if (mark === "current") return { key: "testing", text: null };
      return { key: facts.testPassed ? "test_passed" : "skipped", text: null };
    case "Account":
      if (mark === "current") return { key: stateName === "signing_in" ? "your_email" : stateName === "checking_account" ? "checking" : "picking", text: null };
      return { key: facts.way === "local" ? "no_account" : "with_app", text: null };
    case "Sign in":
      if (mark === "current") return { key: stateName === "checking_account" ? "checking" : "your_email", text: null };
      return { key: "signed_in", text: null };
    case "Wi-Fi":
      if (mark === "current") {
        if (stateName === "checking_home" || stateName === "checking_claim") return { key: "checking", text: null };
        if (stateName === "joining_home") return { key: "joining", text: null };
        if (stateName === "choosing_wifi" || stateName === "home_wifi") return { key: "picking", text: null };
        if (stateName === "sending") return { key: "sending", text: null };
        if (stateName === "waiting_for_board") return { key: "joining", text: null };
        return { key: "linking", text: null };
      }
      if (facts.wifiSkipped) return { key: "skipped", text: null };
      return { key: "on_wifi", text: facts.ssid };
    case "Habit":
      if (mark === "current") return { key: stateName === "naming" || stateName === "local_setup" ? "naming" : "saving", text: null };
      return { key: "named", text: facts.habitName };
    case "Done":
      return { key: facts.asking ? "one_question" : "all_done", text: null };
  }
}

// "Step N of M", from the same bar the list is drawn from (null: no bar).
export function stepPosition(items: readonly StepItem[]): { count: number; index: number } | null {
  const index = items.findIndex((item) => item.mark === "current");
  if (index < 0) return null;
  return { count: items.length, index: index + 1 };
}

// What became of set_my_boards_shown.
export function shownOutcome(answer: unknown): "failed" | "refused" | "shown" | "tooMany" {
  const status = typeof answer === "object" && answer !== null ? (answer as { status?: unknown }).status : null;
  if (status === "ok") return "shown";
  if (status === "display_name_invalid" || status === "display_name_unavailable") return "refused";
  return status === "rate_limited" ? "tooMany" : "failed";
}

// Who sees the board is asked once a new habit is saved or the board's days are on their way
// back. Not after a Wi-Fi change, without an account, or when the setup ended on a refusal.
export function asksShowing({ ctx, name }: { ctx: { daysRestored: boolean; habit: unknown; keptWifi: boolean; localAck: unknown }; name: string }): boolean {
  return name === "done" && !ctx.localAck && !ctx.keptWifi && (Boolean(ctx.habit) || ctx.daysRestored);
}

// A first idea for the @username, from the name: "Zoë de Vries" is zoedevries. Empty when the
// name has no letters a username can hold. taken: the number to add when the plain one is.
export function suggestUsername(first: string, last: string, taken: number | null = null): string {
  const plain = `${first}${last}`
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const number = taken === null ? "" : String(taken);
  const name = plain.slice(0, 20 - number.length);
  return name.length + number.length < 3 || !name ? "" : `${name}${number}`;
}

// Whether the habit step may now say under which name the board is shown. Not while the habit is
// being saved: what arrives then is not read by anyone, and must not count as seen.
export function maySayShowing(now: { kind: string } | null, step: { busy: boolean; said: boolean }) {
  return now !== null && now.kind === "shown" && !step.busy && !step.said;
}

export interface BoardShowing {
  // A habit stays in the app beside the board; the count of boards leaves it out.
  appHabit: boolean;
  // Answered on this page, just now.
  answeredNow: boolean;
  // Boards in the account, this one included.
  boards: number;
  first: string;
  kind: "none" | "shown" | "ask" | "private";
  last: string;
  // The name others see, or would see.
  name: string;
  // No name yet that can be shown: the question asks for both.
  needsName: boolean;
  // The name they had was refused.
  refused: boolean;
  // The person was told on this page, or answered on it.
  seen: boolean;
  // The @username they have (saved), or the one they are choosing.
  username: string;
  usernameSaved: boolean;
  // One idea with a number was refused too: the next has to be the person's own.
  usernameIdeaUsed: boolean;
  // They typed one, so it no longer follows the name.
  usernameTyped: boolean;
  // A "Show" may have reached the server, although no answer came back.
  unsure: boolean;
}

const NOT_SHOWING: BoardShowing = { answeredNow: false, appHabit: false, boards: 1, first: "", kind: "none", last: "", name: "", needsName: false, refused: false, seen: false, unsure: false, username: "", usernameIdeaUsed: false, usernameSaved: false, usernameTyped: false };

interface ShowingAccount {
  ownName(): Promise<{ first: string; last: string; shown: string; username: string } | null>;
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>;
  select(table: string, query: Record<string, string>): Promise<unknown[]>;
}

// Never throws: "none" when the account could not be read.
export async function readShowing(auth: ShowingAccount | null | undefined): Promise<BoardShowing> {
  const none = { ...NOT_SHOWING };
  if (!auth) return none;
  const choice = (await auth.rpc("get_my_board_choice", {}).catch(() => null)) as { answered?: unknown; boards?: unknown; needs_name?: unknown; shown?: unknown } | null;
  if (typeof choice !== "object" || choice === null || typeof choice.answered !== "boolean") return none;
  // They chose private before: the last screen says that this board is private too.
  if (choice.answered && choice.shown !== true) return { ...none, kind: "private", seen: true };
  const own = await auth.ownName().catch(() => null);
  if (choice.answered) return { ...none, kind: "shown", name: own?.shown ?? "" };
  // Unread is not the same as empty: asking now could replace the name and username they have.
  if (!own) return none;
  const boards = typeof choice.boards === "number" ? choice.boards : 1;
  // Not read: the line about a habit in the app is shown to be safe.
  const appHabit = await auth.select("devices", { in_app: "is.true", limit: "1", select: "board_id" }).then((rows) => rows.length > 0, () => true);
  // Without a name to say, both are asked for.
  const needsName = choice.needs_name === true || !own.shown;
  const username = own.username || (needsName ? suggestUsername(own.first, own.last) : suggestUsername(own.shown, ""));
  return { ...none, appHabit, boards, first: own.first, kind: "ask", last: own.last, name: own.shown, needsName, username, usernameSaved: own.username !== "" };
}

// Sends "Share". unsure stays true until a definite answer: it may have reached the server.
export async function sharePressed(auth: ShowingAccount | null | undefined, now: Pick<BoardShowing, "unsure">, displayName: string | null, isTheirs: () => boolean): Promise<ReturnType<typeof shownOutcome>> {
  now.unsure = true;
  const answer = await Promise.resolve(auth?.rpc("set_my_boards_shown", { p_display_name: displayName, p_shown: true })).catch(() => null);
  const outcome = shownOutcome(answer);
  if (outcome !== "failed") {
    now.unsure = false;
    return outcome;
  }
  if (!isTheirs()) return "failed";
  const after = await readShowing(auth);
  if (after.kind !== "none") now.unsure = false;
  return after.kind === "shown" ? "shown" : "failed";
}

// After "Keep private". Not saved: a new board is hidden all the same, and the app asks. Unless a
// "Share" may have arrived before, or a habit in the app may be shared now.
export function saysPrivate(saved: boolean, now: Pick<BoardShowing, "appHabit" | "unsure">): boolean {
  return saved || !(now.unsure || now.appHabit);
}

// What the last screen says about who sees the board. A board whose days came back keeps its own
// setting, so an answer from before says nothing about it.
export function showingNote(now: Pick<BoardShowing, "answeredNow" | "kind" | "seen"> | null, daysRestored: boolean): "shown" | "private" | null {
  if (!now?.seen || (daysRestored && !now.answeredNow)) return null;
  return now.kind === "shown" || now.kind === "private" ? now.kind : null;
}

// Something read for the signed-in person. clear() on every sign-in and
// sign-out: an answer still on its way then belongs to someone else and is dropped.
export function perSignIn<T>() {
  let value: T | null = null;
  let visit = 0;
  let pending: Promise<void> | null = null;
  return {
    clear() {
      value = null;
      pending = null;
      visit += 1;
    },
    get: () => value,
    // Two steps that ask at the same time wait for the same answer.
    read(load: () => Promise<T>): Promise<void> {
      if (value !== null) return Promise.resolve();
      const asked = visit;
      pending ??= load()
        .then((answer) => {
          if (asked === visit) value ??= answer;
        })
        .finally(() => {
          if (asked === visit) pending = null;
        });
      return pending;
    },
  };
}
