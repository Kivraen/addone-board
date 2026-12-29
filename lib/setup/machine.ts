// The setup page's state machine (Docs/plans/r5-browser-setup-design.md, 6).
// `reduce(state, event) -> { state, effects }`, no I/O. A runner (S5,
// lib/setup/run.ts) performs the effects and feeds the results back as events.
//
//   choose_path -> connecting -> probing -> plan_ready -> [flashing] ->
//   reading_board -> [testing] -> [signing_in] -> creating_session -> binding ->
//   [checking_account] -> creating_session -> binding -> choosing_wifi ->
//   sending -> waiting_for_board -> [checking_days -> naming -> saving_habit -> finalizing] -> done
//
// With an account or without is asked first, in choose_path, before the cable
// (`way`). With one, a person who is not signed in does that next (signing_in with
// no board) and comes back to connect.
//
// or, with no account (the only way when this page has no sign-in; only on a
// board whose firmware can do it and that no account owns):
//
//   ... reading_board -> local_setup -> sending_local -> checking_home ->
//   [home_wifi -> joining_home -> checking_home] -> done
//
// One form (habit, when the day starts), one command to the board
// (setup_local), and no cloud call. A refusal returns to the form with what
// was typed. CHOOSE_AGAIN goes back to the question. The last screen can still
// add the board to an account (USE_ACCOUNT): its habit and days stay.
//
// Then the home Wi-Fi, which can be skipped: the habit is saved by now, so
// nothing here ends setup. A Wi-Fi that does not work returns to the list with
// the reason, a pulled cable goes to the last screen. Firmware that does not
// use the home network goes straight there.
//
// Before an erase (PLAN_ACCEPTED with erase) the machine knows from the cloud
// whether the board is in the signed-in account, and asks first when it is or
// when that could not be found out (`eraseStep`). KEEP_WIFI ends the visit of a
// set-up board that only came for an update: it stays on its Wi-Fi.
//
// A new board tests its button and clock first (testing), over USB, while the
// case is open. It can always be skipped, and a board without the test goes on
// as if there were none. The lights have no power yet: see WIRED_AFTER in copy.ts.
//
// plus `failed { code, retryTo }` and `unsupported_browser`.
//
// The habit step (new boards only, not a Wi-Fi change): once the board has
// claimed an onboarding session the page suggests a Goal of 3 days a week called
// "Main habit". The person keeps that or changes the name and the mode
// (Simple, or Goal with 1-7 days a week); "Skip for now" (KEEP_DEFAULTS)
// finishes with the defaults. Either way the page sends
// update_active_habit_metadata_from_app then complete_device_onboarding_session
// (the app hides a claimed board until its session is finalized). A failure
// returns to the form with what was typed; both calls are safe to repeat, and
// after the first one worked a retry with the same habit sends only the second.
// When the cloud says the board cannot do Simple yet (old firmware) the form
// offers Goal, and from then on Skip finishes with Goal, 3 days a week.
//
// Coming back: right after sign-in (checking_account), and on the first
// screen when the page loads signed in, the page asks the cloud for a claimed,
// unfinished new-board session of this account and offers to name its habit.
// With a board plugged in only that board's own session counts: another
// board's waits for the first screen, so it never interrupts this setup.
//
// Covered here: the USB path and the demo board. Hotspot pairing (PAIR_* events)
// belongs to S7 and is ignored until then: on the hotspot the phone binds after
// the board, so the order differs and is not guessed here.
//
// The Wi-Fi password is never kept in the state: it goes from WIFI_ENTERED
// straight into the `provision` effect.
//
// Sign-in (S6): the page signs in outside the machine and reports SIGNED_IN /
// SIGNED_OUT. A sign-in that ends before anything reached the board (creating
// a session, binding, typing the Wi-Fi) returns to signing_in and starts a new
// session after the next SIGNED_IN; once the board has its claim, the board
// decides and the sign-in no longer matters.

import { classifySessionRefusal, normalizeHardwareUid } from "../device-session-binding";
import { checkPlanChoice, InvalidReleaseError, planFirmware } from "./firmware-plan";
import { checkHabitEntry, DEFAULT_SETUP_HABIT, sameHabit } from "./habit";
import type { HabitDraft, HabitEntryError, HabitField } from "./habit";
import { canSetUpLocally, checkLocalEntry } from "./local";
import type { LocalEntryError, LocalField, LocalSendError, LocalSettings } from "./local";
import { BOARD_REASONS, WIFI_REASONS } from "./types";
import type {
  BoardEvent,
  BoardInfo,
  ClockVerdict,
  FirmwareRelease,
  FlashPlan,
  HomeInfo,
  LocalAck,
  ProbeResult,
  ProvisionAck,
  ProvisionPayload,
  ScannedNetwork,
  SessionStatus,
  SetupFlowKind,
  TestSignal,
  UnfinishedSetup,
} from "./types";

export const READ_INFO_TIMEOUT_MS = 10_000;
// The board tries a Wi-Fi for 20 minutes, one try a minute. The page waits as long,
// so a board that gets there late still goes on to the next step by itself.
export const BOARD_RESULT_TIMEOUT_MS = 20 * 60_000 + 30_000;
// The board gives up on a home Wi-Fi by itself, in a minute or less.
export const HOME_JOIN_TIMEOUT_MS = 90_000;
// One automatic new session after a bind failure (design 5.4).
export const MAX_SESSION_ATTEMPTS = 2;

export type SetupStateName =
  | "choose_path"
  | "unsupported_browser"
  | "connecting"
  | "probing"
  | "plan_ready"
  | "flashing"
  | "reading_board"
  | "testing"
  | "local_setup"
  | "sending_local"
  | "checking_home"
  | "home_wifi"
  | "joining_home"
  | "signing_in"
  | "creating_session"
  | "binding"
  | "choosing_wifi"
  | "sending"
  | "waiting_for_board"
  | "checking_claim"
  | "checking_account"
  | "checking_days"
  | "naming"
  | "saving_habit"
  | "finalizing"
  | "done"
  | "failed";

// A retry never returns to choosing_wifi: a failure drops the claim token,
// so the next attempt starts from a new session.
export type RetryTarget = "connecting" | "probing" | "reading_board" | "creating_session";

export interface SetupFailure {
  code: string;
  message?: string | null;
  // null: nothing to retry here; the user starts over.
  retryTo: RetryTarget | null;
}

export interface HabitError {
  // A field rule (lib/setup/habit.ts), or a cloud step that failed.
  // not_owner / session_gone are final: trying again gets the same answer.
  // simple_unsupported: this board cannot do Simple yet; Goal works.
  code: HabitEntryError | "save_failed" | "finalize_failed" | "not_owner" | "session_gone" | "simple_unsupported";
  field: HabitField | null;
  message: string | null;
}

export interface LocalError {
  // A field rule (lib/setup/local.ts), or what the board or the cable said.
  code: LocalEntryError | LocalSendError;
  field: LocalField | null;
}

// A good button is pressed and let go this often. One that locks, or sticks, is not.
export const TEST_PRESSES = 3;

export interface PartsTest {
  // The board it was made on.
  board: string;
  clock: ClockVerdict | null;
  // The button stayed down for seconds.
  held: boolean;
  // The person has finished with it: waiting for the board to leave the test.
  leaving: boolean;
  presses: number;
  // The board started again during the test: a press may short its power.
  restarted: boolean;
}

export function testPassed(test: PartsTest): boolean {
  return test.clock === "working" && test.presses >= TEST_PRESSES && !test.held && !test.restarted;
}

// Why the board is not on the home Wi-Fi: the password was refused, the
// network was not there, or neither is known.
export type HomeError = "password" | "not_found" | "no_answer";

export interface SetupContext {
  // The cloud was asked for an unfinished setup since this sign-in.
  accountChecked: boolean;
  // The id of the last account check asked for. Its answer carries it; any
  // other answer (an earlier check, an earlier sign-in) is dropped. Never reset.
  accountCheckId: number;
  // This attempt's wifi_connecting has been seen. An ending line (reverted,
  // hotspot_reopened) before it belongs to the attempt before: the board
  // flushes queued events after its answer to setup_provision.
  attemptStarted: boolean;
  // Why the user is asked to sign in again ("expired": the sign-in lapsed mid-setup).
  authNotice: "expired" | null;
  boardEvent: BoardEvent | null;
  choiceError: string | null;
  claimToken: string | null;
  // The claimed board the habit was saved for (from the cloud).
  deviceId: string | null;
  // The habit last sent (checked and normalised), kept for the retry and the done screen.
  habit: HabitDraft | null;
  habitError: HabitError | null;
  // update_active_habit_metadata_from_app worked for `habit`: a retry only finalizes.
  habitSaved: boolean;
  // The habit step was offered for a setup found in the account ("Not now" leaves it).
  namingResumed: boolean;
  // The board of the resumed setup, when the account check named it.
  namingBoardUid: string | null;
  // The board had started over; its saved habit and days went back to it.
  daysRestored: boolean;
  // They came from a habit the person had started in the app.
  daysFromApp: boolean;
  // A board started over that has counted days of its own since: "ask" until
  // the person picks its days or the earlier ones, then the pick (Try again).
  daysChoice: "ask" | "keep" | "restore" | null;
  // The cloud refused Simple for this board (old firmware): Skip uses Goal.
  simpleUnsupported: boolean;
  // The mode the cloud's answer to the save gave (the done screen shows it), or null.
  savedMode: { weeklyTarget: number | null } | null;
  // The sessions sent to this board in this visit, oldest first. The board may
  // finish an earlier one after the page gave up on it.
  sentSessions: string[];
  // The board they went to.
  sentTo: string | null;
  // "checking_claim" was entered while the board was still trying.
  boardTrying: boolean;
  // The page just opened, signed in: a board waiting for its habit goes first.
  nameOnOpen: boolean;
  // A provision went to the board: a cancel must reach it too.
  provisionSent: boolean;
  flashed: boolean;
  flashProgress: number;
  // The install choice that started the last write, until the write is done.
  // Try again after a failed write writes again with it, unless the board
  // now needs another choice.
  writeChoice: { erase: boolean; reinstall: boolean } | null;
  // The chip that choice was made for.
  chipId: string | null;
  // Whether the board just read is in the signed-in account. "none": not
  // asked (signed out, or the board has no ID to ask about).
  owner: "none" | "asking" | "mine" | "not_mine" | "unknown";
  // The ID that question is about, and whether the board said it itself (or
  // it was made from the chip's address).
  ownerUid: string | null;
  ownerUidSaid: boolean;
  // The board said before anything was written that it is in an account.
  inAccount: boolean;
  // An erase was picked: waiting for that answer, or asking the person.
  eraseStep: "waiting" | "asking" | null;
  // "Done, keep my Wi-Fi": the board was left on the Wi-Fi it has.
  keptWifi: boolean;
  flow: SetupFlowKind;
  hardwareUid: string | null;
  info: BoardInfo | null;
  linkLost: boolean;
  // Setup without an account: what the board runs, then what was last sent.
  local: LocalSettings | null;
  // The board took it (the done screen says whether it keeps the time).
  localAck: LocalAck | null;
  localError: LocalError | null;
  // Where it is on the home Wi-Fi. Null: not asked yet, or it cannot.
  home: HomeInfo | null;
  homeError: HomeError | null;
  networks: ScannedNetwork[];
  // The board's Wi-Fi scan on the Wi-Fi step: "scanning" while setup_scan
  // runs, "ready" with a list (maybe empty), "unavailable" when the board
  // could not scan (older firmware, busy): the page then asks for the name.
  scan: WifiScanState;
  path: "usb" | "demo" | null;
  plan: FlashPlan | null;
  accounts: boolean; // false: this page and its release have no server
  release: FirmwareRelease | null;
  sessionAttempts: number;
  sessionId: string | null;
  signedIn: boolean;
  // Signing in is a step of this visit: not for a person who came signed in.
  signInStep: boolean;
  // The button and clock of a new board. Null: not tested.
  test: PartsTest | null;
  timerId: number;
  // This browser has no USB (Web Serial): only sign-in and the habit step work.
  usbUnavailable: boolean;
  // With an account or without: the person's answer.
  way: "account" | "local" | null;
  // An unfinished setup found on the first screen, offered there.
  unfinished: UnfinishedSetup | null;
  wifiError: string | null;
}

// "failed": this scan did not work (board busy, no answer) but another may;
// "unavailable": the board has no scan at all (older firmware).
export type WifiScanState = "idle" | "scanning" | "ready" | "failed" | "unavailable";

export interface SetupState {
  ctx: SetupContext;
  failure: SetupFailure | null;
  name: SetupStateName;
}

export type SetupEffect =
  | { type: "openLink" }
  | { type: "probe" }
  | { erase: boolean; plan: FlashPlan; type: "flash" }
  // Is this board in the signed-in account?
  | { hardwareUid: string; type: "checkOwner" }
  | { type: "readInfo" }
  | { flow: SetupFlowKind; type: "createSession" }
  | { hardwareUid: string; sessionId: string; type: "bind" }
  | { type: "scan" }
  // The button and clock of a new board; ends with TEST_READY or TEST_ENDED.
  | { type: "startTest" }
  | { type: "endTest" }
  | { confirmDate: boolean; settings: LocalSettings; type: "setUpLocally" }
  // Has the board claimed one of these already? Asked before a new try.
  | { checkId: number; sessionIds: string[]; type: "findClaimed" }
  | { payload: ProvisionPayload; type: "provision" }
  | { type: "readHome" }
  | { password: string; ssid: string; type: "joinHome" }
  | { sessionId: string; type: "markWaiting" }
  | { sessionId: string; type: "watchSession" }
  | { id: number; ms: number; type: "startTimer" }
  | { type: "cancelBoard" } // link.cancel(): setup_cancel, the board drops the attempt and reverts
  | { type: "close" }
  // hardwareUid: only the setup of this board (the one plugged in).
  | { checkId: number; hardwareUid?: string; type: "findUnfinished" }
  // dayReset: when the day starts on a board that ran without an account.
  | { dayReset?: string; habit: HabitDraft; sessionId: string; type: "saveHabit" }
  | { sessionId: string; type: "finalizeSession" }
  // A board started over in the same account: its saved days go back.
  | { sessionId: string; type: "keepDays" }
  // ask: do not restore over days of the board's own; answer "ask" instead.
  | { ask?: true; sessionId: string; type: "restoreDays" };

export type SetupEvent =
  | { accounts?: boolean; browserSupported: boolean; path: "usb" | "demo"; release: FirmwareRelease | null; type: "START" }
  | { type: "CONNECTED" }
  | { reason?: string; type: "CONNECT_FAILED" }
  | { probe: ProbeResult; type: "PROBED" }
  // confirmed: the person was asked about a board of their own and still erases it.
  | { confirmed?: boolean; erase: boolean; reinstall?: boolean; type: "PLAN_ACCEPTED" }
  // The answer to checkOwner (null: it could not be found out).
  | { hardwareUid: string; own: boolean | null; type: "OWNER" }
  // Back from "This is already your board" to the choice.
  | { type: "ERASE_BACK" }
  // A set-up board, updated or not, that needs nothing else.
  | { type: "KEEP_WIFI" }
  | { fraction: number; type: "FLASH_PROGRESS" }
  | { type: "FLASH_DONE" }
  | { reason?: string; type: "FLASH_FAILED" }
  | { info: BoardInfo; type: "INFO" }
  | { clock: ClockVerdict; type: "TEST_READY" }
  | { signal: TestSignal; type: "TEST_SIGNAL" }
  // Continue, or Skip the test.
  | { type: "LEAVE_TEST" }
  // The board is out of the test, or never had one.
  | { type: "TEST_ENDED" }
  | { code: string; type: "PAIR_CODE" }
  | { type: "PAIR_CONFIRMED" }
  | { reason?: string; type: "PAIR_FAILED" }
  | { type: "SIGNED_IN" }
  | { expired?: boolean; type: "SIGNED_OUT" }
  | { claimToken: string; sessionId: string; type: "SESSION_CREATED" }
  // sessionId: the session the result is about. A result for any other
  // session than the current one is stale and dropped (a late bind of a
  // session from before a sign-out must not pass for the new one).
  | { sessionId?: string; type: "BOUND" }
  // reason: SetupCloudFailure ("signed_out", "not_in_account", "board_limit") when the cloud named one.
  | {
      // step "find": the account check it answers.
      checkId?: number;
      message?: string;
      reason?: string;
      sessionId?: string;
      step: "create" | "bind" | "mark_waiting" | "find" | "claimed" | "save_habit" | "finalize" | "restore" | "owner";
      type: "CLOUD_FAILED";
    }
  // The answer to findUnfinished (null: nothing to finish).
  | { checkId?: number; setup: UnfinishedSetup | null; type: "UNFINISHED" }
  // No USB in this browser: sign in to finish a board's habit.
  | { type: "SIGN_IN_TO_FINISH" }
  // First screen: "Name your habit" for the setup it found.
  | { type: "RESUME_NAMING" }
  // "Not now" on a habit step the page offered for a setup it found.
  | { type: "SKIP_NAMING" }
  // The habit form, as typed: the machine checks it (lib/setup/habit.ts).
  // mode "simple" (no goal) or "goal" (weeklyTarget 1..7).
  | { habit: { mode?: unknown; name?: string | null; weeklyTarget?: unknown }; type: "HABIT_ENTERED" }
  // Setup without an account: the form as typed; the machine checks it.
  | {
      dayReset?: string | null;
      habit: { mode?: unknown; name?: string | null; weeklyTarget?: unknown };
      timezone?: string | null;
      type: "LOCAL_ENTERED";
    }
  | { ack: LocalAck; type: "LOCAL_DONE" }
  | { reason?: string | null; type: "LOCAL_FAILED" }
  // The answer to readHome (null: this board does not use the home network).
  | { home: HomeInfo | null; type: "HOME" }
  // The last screen's way (back) to the Wi-Fi step, and the way out of it.
  // While the board is joining, SKIP_HOME_WIFI stops that first.
  | { type: "CHANGE_HOME_WIFI" }
  // Another network or password, while the board still tries the first.
  | { type: "CHANGE_WIFI" }
  | { type: "SKIP_HOME_WIFI" }
  // With an account or without: the answers, and back to the question.
  | { type: "USE_ACCOUNT" }
  | { type: "USE_NO_ACCOUNT" }
  | { type: "CHOOSE_AGAIN" }
  // The board is in another account: sign in with that one (after a sign-out).
  | { type: "OTHER_ACCOUNT" }
  // "Skip for now": finish with the suggested habit (Goal, "Main habit").
  | { type: "KEEP_DEFAULTS" }
  | { type: "KEEP_BOARD_DAYS" }
  | { type: "BRING_DAYS_BACK" }
  // saved: the mode from the cloud's answer, when it gave one.
  | { deviceId?: string; saved?: { weeklyTarget: number | null }; sessionId: string; type: "HABIT_SAVED" }
  | { sessionId: string; type: "SESSION_FINALIZED" }
  | { restored: boolean | "ask" | "app"; sessionId: string; type: "DAYS_CHECKED" }
  | { sessionId: string; type: "DAYS_KEPT" }
  | { networks: ScannedNetwork[]; type: "NETWORKS" }
  // setup_scan failed or was refused (not_available on older firmware).
  | { reason?: string; type: "SCAN_FAILED" }
  // "Scan again" on the Wi-Fi step.
  | { type: "RESCAN" }
  | { password: string; ssid: string; type: "WIFI_ENTERED" }
  | { ack: ProvisionAck; type: "PROVISION_ACK" }
  | { message?: string; reason: string; type: "PROVISION_REFUSED" }
  | { event: BoardEvent; type: "BOARD_EVENT" }
  | { checkId: number; sessionId: string | null; type: "CLAIMED_CHECKED" }
  // sessionId: the one it is about, when not the newest.
  | { sessionId?: string; status: SessionStatus; type: "SESSION_STATUS" }
  | { timerId: number; type: "TIMEOUT" }
  | { type: "RETRY" }
  | { type: "CANCEL" }
  | { type: "DISCONNECTED" };

export interface Transition {
  effects: SetupEffect[];
  state: SetupState;
}

function initialContext(signedIn = false): SetupContext {
  return {
    accountChecked: false,
    accountCheckId: 0,
    attemptStarted: false,
    authNotice: null,
    boardEvent: null,
    choiceError: null,
    claimToken: null,
    daysChoice: null,
    daysFromApp: false,
    daysRestored: false,
    deviceId: null,
    habit: null,
    habitError: null,
    habitSaved: false,
    namingBoardUid: null,
    namingResumed: false,
    boardTrying: false,
    nameOnOpen: false,
    provisionSent: false,
    sentSessions: [],
    sentTo: null,
    flashed: false,
    flashProgress: 0,
    chipId: null,
    writeChoice: null,
    owner: "none",
    ownerUid: null,
    ownerUidSaid: false,
    inAccount: false,
    eraseStep: null,
    keptWifi: false,
    flow: "onboarding",
    hardwareUid: null,
    info: null,
    linkLost: false,
    local: null,
    localAck: null,
    localError: null,
    home: null,
    homeError: null,
    networks: [],
    path: null,
    scan: "idle",
    plan: null,
    accounts: true,
    release: null,
    sessionAttempts: 0,
    sessionId: null,
    signedIn,
    signInStep: !signedIn,
    simpleUnsupported: false,
    savedMode: null,
    test: null,
    timerId: 0,
    unfinished: null,
    usbUnavailable: false,
    way: null,
    wifiError: null,
  };
}

export function initialSetupState(options: { signedIn?: boolean } = {}): SetupState {
  return { ctx: initialContext(options.signedIn ?? false), failure: null, name: "choose_path" };
}

// --- Wi-Fi entry rules (the board's codec rules, firmware/src/provisioning_codec.*) ---

const utf8 = new TextEncoder();

export type WifiEntryError = "ssid_missing" | "ssid_too_long" | "password_length" | "control_character";

// Which field an entry error is about, so the page can point at it.
export function wifiEntryField(error: WifiEntryError, ssid: string): "ssid" | "password" {
  if (error === "password_length") return "password";
  // eslint-disable-next-line no-control-regex
  if (error === "control_character") return /[\u0000-\u001f\u007f]/.test(ssid) ? "ssid" : "password";
  return "ssid";
}

export function wifiEntryMessage(error: WifiEntryError): string {
  return WIFI_ENTRY_MESSAGES[error];
}

export function validateWifiEntry(ssid: string, password: string): WifiEntryError | null {
  const ssidBytes = utf8.encode(ssid).length;
  if (ssidBytes === 0) return "ssid_missing";
  if (ssidBytes > 32) return "ssid_too_long";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(ssid) || /[\u0000-\u001f\u007f]/.test(password)) return "control_character";
  const passwordBytes = utf8.encode(password).length;
  // The AP contract sets no minimum (empty means an open network); a router
  // refusing a short one is reported by the board as a wrong password.
  if (passwordBytes > 63) return "password_length";
  return null;
}

const WIFI_ENTRY_MESSAGES: Record<WifiEntryError, string> = {
  control_character: "The network name or password holds a character the board cannot use.",
  password_length: "Wi-Fi passwords longer than 63 characters are not supported.",
  ssid_missing: "Enter the network name.",
  ssid_too_long: "Wi-Fi names longer than 32 bytes are not supported.",
};

const CLAIM_TOKEN_PATTERN = /^[\x21-\x7e](?:[\x20-\x7e]{0,254}[\x21-\x7e])?$/;

export function boardIsSetUp(info: BoardInfo): boolean {
  return info.ready_for_tracking === true && info.has_operating_token === true;
}

// The ID to look a board up by before anything is written: what it said, or
// (firmware that says none) the ID older firmware makes from the chip's address.
export function probedHardwareUid(probe: ProbeResult): string | null {
  const said = normalizeHardwareUid(probe.info?.hardware_uid);
  if (said) return said;
  const mac = (probe.chipId ?? "").replace(/:/g, "").toUpperCase();
  return /^[0-9A-F]{12}$/.test(mac) ? `AO_${mac}` : null;
}

// --- Transitions ---------------------------------------------------------------------------

function go(state: SetupState, name: SetupStateName, ctx: Partial<SetupContext> = {}): SetupState {
  // Asked to sign in: the step stays in the list, also once it is done. Before the
  // board is connected it is part of the first step.
  const signInStep = name === "signing_in" && (ctx.way ?? state.ctx.way) !== null && !(ctx.hardwareUid ?? state.ctx.hardwareUid) ? { signInStep: false } : name === "signing_in" ? { signInStep: true } : {};
  return { ctx: { ...state.ctx, ...ctx, ...signInStep }, failure: null, name };
}

// Done, failed and cancelled keep no claim token (the Wi-Fi password is never kept).
function fail(state: SetupState, failure: SetupFailure, ctx: Partial<SetupContext> = {}): Transition {
  return { effects: [], state: { ctx: { ...state.ctx, ...ctx, claimToken: null }, failure, name: "failed" } };
}

// Before a new try: a board that has joined meanwhile must not be sent another
// setup, which it would never finish.
function checkClaim(state: SetupState, boardTrying: boolean): Transition {
  const checkId = state.ctx.accountCheckId + 1;
  return {
    effects: [{ checkId, sessionIds: state.ctx.sentSessions, type: "findClaimed" }],
    state: go(state, "checking_claim", { accountCheckId: checkId, boardTrying }),
  };
}

// The board claimed its session. A new board goes on to its habit; a Wi-Fi
// change is done.
function finish(state: SetupState, ctx: Partial<SetupContext> = {}): Transition {
  if (state.ctx.flow === "onboarding") {
    // The claimed one can be an earlier setup, not the newest.
    const sessionId = ctx.sessionId ?? state.ctx.sessionId;
    const next = { ...ctx, claimToken: null, ...NAMING_START, namingResumed: false };
    if (!sessionId) return { effects: [], state: go(state, "naming", next) };
    return { effects: [{ ...(state.ctx.info?.standalone ? { ask: true as const } : {}), sessionId, type: "restoreDays" }], state: go(state, "checking_days", next) };
  }
  return { effects: [], state: go(state, "done", { ...ctx, claimToken: null }) };
}

// Nothing more for a board that is set up: it goes on as it was.
function keepWifi(state: SetupState): Transition {
  if (!state.ctx.info || !boardIsSetUp(state.ctx.info)) return stay(state);
  return { effects: [{ type: "close" }], state: go(state, "done", { authNotice: null, claimToken: null, keptWifi: true, wifiError: null }) };
}

const NAMING_START: Partial<SetupContext> = { deviceId: null, habitError: null, habitSaved: false, namingBoardUid: null, savedMode: null, daysChoice: null, daysFromApp: false, daysRestored: false, simpleUnsupported: false };

// Asks the cloud for an unfinished setup; only the answer to this request counts.
function checkAccount(state: SetupState, name: SetupStateName, ctx: Partial<SetupContext> = {}): Transition {
  const checkId = state.ctx.accountCheckId + 1;
  const board = name === "checking_account" ? state.ctx.hardwareUid : null;
  return { effects: [{ checkId, ...(board ? { hardwareUid: board } : {}), type: "findUnfinished" }], state: go(state, name, { ...ctx, accountCheckId: checkId }) };
}

// After sign-in: ask the cloud once for an unfinished setup, then go on.
function enterSignedIn(state: SetupState, ctx: Partial<SetupContext> = {}): Transition {
  // What a setup without an account left behind ends here: the board gets an account now.
  const next = { ...state, ctx: { ...state.ctx, home: null, localAck: null, ...ctx } };
  if (!next.ctx.accountChecked) return checkAccount(next, "checking_account");
  if (!next.ctx.hardwareUid) return { effects: [], state: go(next, firstScreen(next.ctx)) };
  // Plugged in again after a try: it may have joined meanwhile.
  if (next.ctx.sentSessions.length > 0) return checkClaim(next, false);
  return enter(next, "creating_session", { sessionAttempts: 0 });
}

// With an account: sign in first, unless that has happened.
function useAccount(state: SetupState, ctx: Partial<SetupContext> = {}): Transition {
  const next: Partial<SetupContext> = { ...ctx, localError: null, way: "account" };
  return state.ctx.signedIn ? enterSignedIn(state, next) : { effects: [], state: go(state, "signing_in", next) };
}

function useNoAccount(state: SetupState): Transition {
  return { effects: [], state: go(state, "local_setup", { authNotice: null, local: state.ctx.local ?? state.ctx.info?.local ?? null, way: "local" }) };
}

// Back to the question, or to the last screen when the board runs without an account by now.
function chooseAgain(state: SetupState): Transition {
  if (state.ctx.localAck) return { effects: [], state: go(state, "done", { authNotice: null, way: "local" }) };
  if (state.ctx.hardwareUid || !state.ctx.way) return stay(state);
  return { effects: [], state: go(state, firstScreen(state.ctx), { authNotice: null, way: null }) };
}

// The first screen: the path choice, or the no-USB message.
function firstScreen(ctx: SetupContext): SetupStateName {
  return ctx.usbUnavailable ? "unsupported_browser" : "choose_path";
}

// Nothing to finish: on with the board that is connected, or back to the start.
function afterAccountCheck(state: SetupState, ctx: Partial<SetupContext> = {}): Transition {
  const next = { ...state, ctx: { ...state.ctx, accountChecked: true, ...ctx } };
  if (next.ctx.hardwareUid) return enter(next, "creating_session", { sessionAttempts: 0 });
  return { effects: [], state: go(next, firstScreen(next.ctx)) };
}

// A setup left unfinished may have been left at the question which days to
// keep, so that is asked again before the habit.
function startNaming(state: SetupState, setup: UnfinishedSetup): Transition {
  return {
    effects: [{ ask: true, sessionId: setup.sessionId, type: "restoreDays" }],
    state: go(state, "checking_days", {
      ...NAMING_START,
      accountChecked: true,
      deviceId: setup.deviceId,
      habit: null,
      namingBoardUid: setup.hardwareUid ?? null,
      namingResumed: true,
      sessionId: setup.sessionId,
      unfinished: null,
    }),
  };
}

// Try again after a failed write writes with the choice made before, when
// that choice still fits the board read again: an erase stays an erase; a
// choice that kept the data needs the same plan as before.
export function rewriteWithSameChoice(before: FlashPlan, now: FlashPlan, choice: { erase: boolean; reinstall: boolean }): boolean {
  const check = checkPlanChoice(now, choice);
  if (!check.ok || !check.writes) return false;
  if (choice.erase) return true;
  return before.kind === now.kind && before.askKeepOrErase === now.askKeepOrErase && before.eraseRequired === now.eraseRequired && before.releaseVersion === now.releaseVersion;
}

// Whether the check after sign-in goes straight to the habit: no board is
// plugged in, or it is the plugged-in board's own setup and that board is on
// its Wi-Fi already (set up before, or claimed in this visit). A board that
// was erased since goes through the Wi-Fi step like any new one.
function namesNow(ctx: SetupContext, setup: UnfinishedSetup): boolean {
  if (!ctx.hardwareUid) return true;
  return setup.hardwareUid === ctx.hardwareUid && (ctx.flow === "recovery" || ctx.provisionSent);
}

const FINAL_HABIT_ERRORS: ReadonlySet<string> = new Set(["not_owner", "session_gone"]);

function cloudHabitError(event: { message?: string; reason?: string }, fallback: "save_failed" | "finalize_failed"): HabitError {
  if (fallback === "save_failed" && event.reason === "simple_unsupported") return { code: "simple_unsupported", field: "mode", message: event.message ?? null };
  const code = event.reason === "not_owner" || event.reason === "session_gone" ? event.reason : fallback;
  return { code, field: null, message: event.message ?? null };
}

// Save a checked habit (or only finalize, when this very habit is saved already).
// What the habit step starts with and "Skip for now" saves.
export function suggestedHabit(ctx: Pick<SetupContext, "info" | "namingResumed" | "simpleUnsupported">): HabitDraft {
  const own = ctx.namingResumed ? null : (ctx.info?.local?.habit ?? null);
  if (!own) return DEFAULT_SETUP_HABIT;
  return ctx.simpleUnsupported && own.weeklyTarget === null ? { ...own, weeklyTarget: DEFAULT_SETUP_HABIT.weeklyTarget } : own;
}

function saveOrFinalize(state: SetupState, habit: HabitDraft): Transition {
  const { ctx } = state;
  if (!ctx.sessionId) return stay(state, { habitError: { code: "save_failed", field: null, message: "no_session" } });
  // The habit is saved already (the second call failed): finalize only.
  if (ctx.habitSaved && sameHabit(ctx.habit, habit)) {
    return {
      effects: [{ sessionId: ctx.sessionId, type: "finalizeSession" }],
      state: go(state, "finalizing", { habitError: null }),
    };
  }
  // What the board itself runs with, and only for that board: another one can wait for its habit.
  const thisBoard = !ctx.namingResumed || (ctx.namingBoardUid !== null && ctx.namingBoardUid === ctx.hardwareUid);
  const dayReset = thisBoard ? ctx.info?.local?.dayReset : undefined;
  return {
    effects: [{ ...(dayReset ? { dayReset } : {}), habit, sessionId: ctx.sessionId, type: "saveHabit" }],
    state: go(state, "saving_habit", { habit, habitError: null, habitSaved: false, savedMode: null }),
  };
}

// The board's refusals of setup_local that the page words.
const LOCAL_REFUSALS: ReadonlySet<string> = new Set(["busy", "date_check", "has_account", "invalid_payload", "storage_failed", "time_invalid", "timezone_unknown"]);

// The habit step's states, after the board's claim.
const NAMING_STATES: ReadonlySet<SetupStateName> = new Set(["checking_days", "naming", "saving_habit", "finalizing"]);

function stay(state: SetupState, ctx: Partial<SetupContext> = {}): Transition {
  return { effects: [], state: { ...state, ctx: { ...state.ctx, ...ctx } } };
}

// Entering a state that starts work.
function enter(state: SetupState, name: RetryTarget, ctx: Partial<SetupContext> = {}): Transition {
  const next = go(state, name, ctx);
  switch (name) {
    case "connecting":
      return { effects: [{ type: "openLink" }], state: next };
    case "probing":
      return { effects: [{ type: "probe" }], state: next };
    case "reading_board": {
      const timerId = next.ctx.timerId + 1;
      return {
        effects: [{ type: "readInfo" }, { id: timerId, ms: READ_INFO_TIMEOUT_MS, type: "startTimer" }],
        state: { ...next, ctx: { ...next.ctx, timerId } },
      };
    }
    case "creating_session":
      return {
        effects: [{ flow: next.ctx.flow, type: "createSession" }],
        state: {
          ...next,
          ctx: { ...next.ctx, claimToken: null, sessionAttempts: next.ctx.sessionAttempts + 1, sessionId: null },
        },
      };
  }
}

// A new board on USB has the test. Not one that is set up (also just now), joining, or used without an account.
function hasTest({ info, localAck, path }: SetupContext): boolean {
  return path === "usb" && info !== null && localAck === null && !boardIsSetUp(info) && info.ready_for_tracking !== true && !info.standalone && !info.pending_claim;
}

// The board is read (and tested): on to the account, or to the form without one.
function afterReading(state: SetupState): Transition {
  const { ctx } = state;
  const local = ctx.way === "local";
  if (ctx.info && canSetUpLocally(ctx.info) && (local || (!ctx.signedIn && (!ctx.accounts || (ctx.way === null && ctx.info.standalone))))) {
    return { effects: [], state: go(state, "local_setup", { local: ctx.info.local ?? null, localAck: null, localError: null }) };
  }
  if (!ctx.signedIn) return { effects: [], state: go(state, "signing_in") };
  return enterSignedIn(state);
}

// The list from an earlier visit (a refused password) is shown again
// without a new scan; otherwise the board scans.
function enterChoosingWifi(state: SetupState, ctx: Partial<SetupContext> = {}): Transition {
  if (state.ctx.scan === "ready" && state.ctx.networks.length > 0) {
    return { effects: [], state: go(state, "choosing_wifi", ctx) };
  }
  return { effects: [{ type: "scan" }], state: go(state, "choosing_wifi", { ...ctx, scan: "scanning" }) };
}

function onScan(state: SetupState, event: Extract<SetupEvent, { type: "NETWORKS" | "SCAN_FAILED" | "RESCAN" }>): Transition {
  const { networks, scan } = state.ctx;
  if (event.type === "NETWORKS") return stay(state, { networks: event.networks, scan: "ready" });
  // A failed new scan keeps the list it would have replaced.
  if (event.type === "SCAN_FAILED") return stay(state, { scan: networks.length > 0 ? "ready" : event.reason === "not_available" ? "unavailable" : "failed" });
  if (scan === "scanning") return stay(state);
  return { effects: [{ type: "scan" }], state: stay(state, { scan: "scanning" }).state };
}

function enterHomeWifi(state: SetupState, homeError: HomeError | null, first: SetupEffect[] = []): Transition {
  const known = state.ctx.scan === "ready" && state.ctx.networks.length > 0;
  return {
    effects: known ? first : [...first, { type: "scan" }],
    state: go(state, "home_wifi", { homeError, scan: known ? "ready" : "scanning" }),
  };
}

function onHomeEvent(state: SetupState, event: BoardEvent): Transition {
  if (event.event === "wifi_connecting") return stay(state, { attemptStarted: true });
  if (event.event === "claimed") return { effects: [{ type: "readHome" }], state: go(state, "checking_home") };
  if (!state.ctx.attemptStarted) return stay(state); // the attempt before
  if (event.event === "wifi_failed") {
    // The board stops after the first failure it reports, final or not.
    const notFound = event.wifi_reason === WIFI_REASONS.noApFound;
    return enterHomeWifi(state, notFound ? "not_found" : event.reason === BOARD_REASONS.wrongPassword ? "password" : "no_answer");
  }
  if (event.event === "reverted" || event.event === "hotspot_reopened") return enterHomeWifi(state, "no_answer");
  return stay(state);
}

const HOME_STATES: ReadonlySet<SetupStateName> = new Set(["checking_home", "home_wifi", "joining_home"]);

// States where a lapsed sign-in sends the user back to sign in: nothing has
// reached the board yet.
const BEFORE_BOARD: ReadonlySet<SetupStateName> = new Set(["creating_session", "binding", "choosing_wifi"]);

// States before the sign-in step: a sign-in or sign-out made elsewhere
// (another tab, the app) decides whether that step is still to come.
const BEFORE_SIGN_IN: ReadonlySet<SetupStateName> = new Set(["choose_path", "unsupported_browser", "connecting", "probing", "plan_ready", "flashing", "reading_board", "testing"]);

function signedOut(state: SetupState, expired: boolean): Transition {
  // Another account may sign in next: what the cloud said about this one goes.
  // An account check in flight belongs to the old sign-in: its answer is dropped.
  const ctx: Partial<SetupContext> = {
    accountCheckId: state.ctx.accountCheckId + 1,
    accountChecked: false,
    authNotice: expired ? "expired" : null,
    eraseStep: null,
    owner: "none",
    ownerUid: null,
    signedIn: false,
    sentSessions: [],
    sentTo: null,
    unfinished: null,
  };
  // The habit step and the account check need the sign-in: sign in again,
  // then the check finds the unfinished setup again. The next person may be
  // someone else: nothing of the habit is kept.
  if (NAMING_STATES.has(state.name) || state.name === "checking_account" || state.name === "checking_claim") {
    return {
      effects: [],
      state: go(state, "signing_in", { ...ctx, ...NAMING_START, claimToken: null, habit: null, namingResumed: false, sessionId: null }),
    };
  }
  if (BEFORE_BOARD.has(state.name)) {
    return { effects: [], state: go(state, "signing_in", { ...ctx, claimToken: null, sessionId: null, wifiError: null }) };
  }
  // The board has the claim already; the page's copy goes with the sign-in.
  // Not connected yet: the question again.
  if (state.name === "choose_path") return stay(state, { ...ctx, claimToken: null, signInStep: true, way: null });
  return stay(state, { ...ctx, claimToken: null, ...(BEFORE_SIGN_IN.has(state.name) ? { signInStep: true } : {}) });
}

// Claim failures whose detail the cloud session carries (last_error).
const CLAIM_FAILURE_CODES: ReadonlySet<string> = new Set(["claim_refused", "claim_failed"]);

// Events that end the attempt on the board. `reverted` and
// `hotspot_reopened` follow a failure line, except when the attempt ended
// without one (cancelled from elsewhere, storage failure): then they decide.
function isDecisive(event: BoardEvent): boolean {
  return (
    event.event === "claimed" ||
    event.event === "claim_failed" ||
    (event.event === "wifi_failed" && event.final === true) ||
    event.event === "reverted" ||
    event.event === "hotspot_reopened"
  );
}

function onBoardEvent(state: SetupState, event: BoardEvent): Transition {
  const ctx = { boardEvent: event };
  if (event.event === "claimed") {
    return finish(state, ctx);
  }
  if (event.event === "wifi_failed" && event.final) {
    if (event.reason === BOARD_REASONS.wrongPassword) {
      // The board ended its attempt and told the cloud nothing: the session
      // and its claim token are unspent, and the board takes the same pair
      // again as a new attempt (ProvisioningCore::submit). Kept for the retry.
      return enterChoosingWifi(state, {
        ...ctx,
        // It never joined, so it isn't on its way into an account.
        provisionSent: false,
        wifiError: "The board could not join this network: the password was refused.",
      });
    }
    // deadline or storage_failed: the page words it from the reason, never
    // from the board's text.
    return fail(state, { code: "wifi_failed", message: event.reason ?? null, retryTo: "creating_session" }, ctx);
  }
  if (event.event === "claim_failed") {
    // The session's claim is refused, or never confirmed: a retry needs a new
    // session. The board's message names the refusal (mapped to page copy).
    return fail(state, { code: event.reason || "claim_failed", message: event.message ?? null, retryTo: "creating_session" }, ctx);
  }
  if (event.event === "reverted" || event.event === "hotspot_reopened") {
    if (!state.ctx.attemptStarted) return stay(state); // the attempt before
    // The attempt ended with no failure line before it.
    return fail(state, { code: "board_stopped", message: event.reason ?? null, retryTo: "creating_session" }, ctx);
  }
  return stay(state, ctx);
}

export function reduce(state: SetupState, event: SetupEvent): Transition {
  const { ctx } = state;

  // A cloud result about another session than the current one: stale.
  if (
    (event.type === "BOUND" || event.type === "CLOUD_FAILED" || event.type === "HABIT_SAVED" || event.type === "SESSION_FINALIZED" || event.type === "DAYS_CHECKED" || event.type === "DAYS_KEPT") &&
    event.sessionId !== undefined &&
    event.sessionId !== ctx.sessionId
  ) {
    return stay(state);
  }

  // An account check other than the last one asked for: stale.
  if ((event.type === "UNFINISHED" || (event.type === "CLOUD_FAILED" && event.step === "find")) && event.checkId !== undefined && event.checkId !== ctx.accountCheckId) {
    return stay(state);
  }

  // Valid in any state.
  if (event.type === "CANCEL") {
    // After the claim there is no attempt on the board to drop.
    const boardAttempt = state.name === "joining_home" || (ctx.provisionSent && state.name !== "done" && !NAMING_STATES.has(state.name));
    const effects: SetupEffect[] = (state.name === "testing" || state.name === "reading_board") && ctx.test ? [{ type: "endTest" }, { type: "close" }] : boardAttempt ? [{ type: "cancelBoard" }, { type: "close" }] : [{ type: "close" }];
    const base = initialSetupState({ signedIn: ctx.signedIn });
    const fresh: SetupState = {
      ...base,
      ctx: { ...base.ctx, accountCheckId: ctx.accountCheckId, usbUnavailable: ctx.usbUnavailable },
      name: ctx.usbUnavailable ? "unsupported_browser" : "choose_path",
    };
    // Back on the first screen, signed in: look for a setup to finish.
    if (ctx.signedIn) {
      const checked = checkAccount(fresh, fresh.name);
      return { effects: [...effects, ...checked.effects], state: checked.state };
    }
    return { effects, state: fresh };
  }
  if (event.type === "SIGNED_IN") {
    if (state.name === "signing_in") {
      return enterSignedIn(state, { authNotice: null, sessionAttempts: 0, signedIn: true });
    }
    // The page loaded signed in: look for a setup to finish.
    if ((state.name === "choose_path" || state.name === "unsupported_browser") && !ctx.accountChecked && !ctx.signedIn) {
      return checkAccount(state, state.name, { authNotice: null, nameOnOpen: ctx.way === null, signedIn: true, signInStep: false });
    }
    return stay(state, { authNotice: null, signedIn: true, ...(!ctx.signedIn && BEFORE_SIGN_IN.has(state.name) ? { signInStep: false } : {}) });
  }
  if (event.type === "SIGNED_OUT") {
    return signedOut(state, event.expired === true);
  }
  if (event.type === "CLOUD_FAILED" && event.reason === "signed_out") {
    return signedOut(state, true);
  }
  if (event.type === "DISCONNECTED") {
    if (state.name === "waiting_for_board") {
      // The board keeps its pending claim across a reboot; the cloud watch decides.
      return stay(state, { linkLost: true });
    }
    // The habit is saved: only the Wi-Fi is left out.
    if (HOME_STATES.has(state.name)) return { effects: [], state: go(state, "done", { linkLost: true }) };
    if (state.name === "done" && ctx.localAck) return stay(state, { linkLost: true });
    if (state.name === "choose_path" || state.name === "done" || state.name === "failed" || state.name === "unsupported_browser") {
      return stay(state);
    }
    // The board is claimed: naming the habit needs only the cloud.
    if (NAMING_STATES.has(state.name)) return stay(state, { linkLost: true });
    // The message names the step it happened in (writing or not).
    return fail(state, { code: "disconnected", message: state.name, retryTo: "connecting" });
  }
  if (event.type === "TIMEOUT" && event.timerId !== ctx.timerId) {
    return stay(state); // an old timer
  }

  switch (state.name) {
    case "choose_path":
    case "unsupported_browser":
      if (event.type === "UNFINISHED") {
        const next = { accountChecked: true, nameOnOpen: false, unfinished: event.setup };
        return event.setup && ctx.nameOnOpen ? startNaming({ ...state, ctx: { ...ctx, ...next } }, event.setup) : stay(state, next);
      }
      if (event.type === "CLOUD_FAILED" && event.step === "find") return stay(state, { accountChecked: true });
      if (event.type === "RESUME_NAMING" && ctx.unfinished && ctx.signedIn) return startNaming(state, ctx.unfinished);
      if (event.type === "USE_ACCOUNT") return ctx.signedIn ? stay(state, { nameOnOpen: false, way: "account" }) : { effects: [], state: go(state, "signing_in", { hardwareUid: null, info: null, path: null, way: "account" }) };
      if (event.type === "USE_NO_ACCOUNT") return stay(state, { nameOnOpen: false, way: "local" });
      if (event.type === "CHOOSE_AGAIN") return chooseAgain(state);
      // Naming needs no USB: a browser without it can still sign in for it.
      if (event.type === "SIGN_IN_TO_FINISH" && !ctx.signedIn) {
        return { effects: [], state: go(state, "signing_in", { hardwareUid: null, info: null, path: null }) };
      }
      if (event.type === "START") {
        if (!event.browserSupported) {
          return { effects: [], state: go(state, "unsupported_browser", { usbUnavailable: true }) };
        }
        if (ctx.usbUnavailable) break;
        return enter(state, "connecting", { ...initialContext(ctx.signedIn), accountCheckId: ctx.accountCheckId, accounts: event.accounts !== false, path: event.path, release: event.release, way: ctx.way });
      }
      break;

    case "connecting":
      if (event.type === "CONNECTED") return enter(state, "probing", { linkLost: false });
      if (event.type === "CONNECT_FAILED") return fail(state, { code: event.reason ?? "connect_failed", retryTo: "connecting" });
      break;

    case "probing":
      if (event.type === "PROBED") {
        if (!ctx.release) return fail(state, { code: "no_release", retryTo: null });
        // Another board may have been connected since: nothing decided for the
        // first one holds for it.
        const chipId = event.probe.chipId ?? null;
        const sameBoard = chipId !== null && chipId === ctx.chipId;
        let plan: FlashPlan;
        try {
          // A write that failed part way may leave a board that cannot answer:
          // what was decided before it stands.
          const decided = sameBoard && ctx.writeChoice !== null && ctx.plan?.kind === "update";
          plan = planFirmware(event.probe, ctx.release, { accounts: ctx.accounts || decided });
        } catch (error) {
          if (error instanceof InvalidReleaseError) {
            return fail(state, { code: "invalid_release", message: error.message, retryTo: null });
          }
          throw error;
        }
        if (plan.kind === "probe_incomplete") return fail(state, { code: "probe_incomplete", retryTo: "probing" }, { plan });
        // Try again after a failed write: write again straight away. Not when the board now says
        // it is in an account and the choice was to use it without one: the plan step stops there.
        const inAccount = event.probe.info?.ready_for_tracking === true;
        const leftAlone = ctx.way === "local" && inAccount && !ctx.writeChoice?.erase;
        if (sameBoard && !leftAlone && ctx.writeChoice && ctx.plan && rewriteWithSameChoice(ctx.plan, plan, ctx.writeChoice)) {
          return {
            effects: [{ erase: ctx.writeChoice.erase, plan, type: "flash" }],
            state: go(state, "flashing", { choiceError: null, flashProgress: 0, plan }),
          };
        }
        // Asked now, so the answer is there before an erase is picked. An
        // empty board has nothing to keep: no question.
        const ownerUid = ctx.signedIn && !plan.erasePreTicked ? probedHardwareUid(event.probe) : null;
        return {
          effects: ownerUid ? [{ hardwareUid: ownerUid, type: "checkOwner" }] : [],
          state: go(state, "plan_ready", { chipId, choiceError: null, eraseStep: null, inAccount, owner: ownerUid ? "asking" : "none", ownerUid, ownerUidSaid: normalizeHardwareUid(event.probe.info?.hardware_uid) !== null, plan, writeChoice: null }),
        };
      }
      break;

    case "plan_ready":
      if (event.type === "PLAN_ACCEPTED" && ctx.plan) {
        const check = checkPlanChoice(ctx.plan, { erase: event.erase, reinstall: event.reinstall });
        if (!check.ok) return stay(state, { choiceError: check.reason });
        // Without an account, for a board that is in one: not even an update.
        if (ctx.way === "local" && ctx.inAccount && !event.erase) return fail(state, { code: "board_in_account", retryTo: null }, { choiceError: null, eraseStep: null });
        if (!check.writes) return enter(state, "reading_board", { choiceError: null, eraseStep: null, flashed: false });
        if (event.erase && !event.confirmed) {
          if (ctx.owner === "asking") return stay(state, { choiceError: null, eraseStep: "waiting" });
          if (ctx.owner === "mine" || ctx.owner === "unknown") return stay(state, { choiceError: null, eraseStep: "asking" });
        }
        return {
          effects: [{ erase: event.erase, plan: ctx.plan, type: "flash" }],
          state: go(state, "flashing", { choiceError: null, eraseStep: null, flashProgress: 0, writeChoice: { erase: event.erase, reinstall: event.reinstall === true } }),
        };
      }
      if (event.type === "OWNER" && ctx.owner === "asking" && event.hardwareUid === ctx.ownerUid) {
        // An AddOne board that did not say its ID may be there under another one.
        const sure = event.own === true || (event.own === false && (ctx.ownerUidSaid || !ctx.plan?.addOneSeen));
        const owner = !sure ? "unknown" : event.own ? "mine" : "not_mine";
        const next = stay(state, { owner });
        // The erase picked meanwhile.
        return ctx.eraseStep === "waiting" ? reduce(next.state, { erase: true, type: "PLAN_ACCEPTED" }) : next;
      }
      if (event.type === "ERASE_BACK") return stay(state, { eraseStep: null });
      break;

    case "flashing":
      if (event.type === "FLASH_PROGRESS") {
        return stay(state, { flashProgress: Math.min(1, Math.max(ctx.flashProgress, event.fraction)) });
      }
      if (event.type === "FLASH_DONE") return enter(state, "reading_board", { flashProgress: 1, flashed: true, writeChoice: null });
      // Rewriting is safe; probe again, the board may have changed.
      if (event.type === "FLASH_FAILED") return fail(state, { code: "flash_failed", message: event.reason ?? null, retryTo: "probing" });
      break;

    case "reading_board":
      if (event.type === "INFO") {
        const hardwareUid = normalizeHardwareUid(event.info.hardware_uid);
        if (!hardwareUid) {
          return fail(state, { code: event.info.identity_state === "error" ? "identity_damaged" : "no_identity", retryTo: "reading_board" }, { info: event.info });
        }
        if (ctx.flashed && ctx.plan && event.info.firmware_version !== ctx.plan.releaseVersion) {
          return fail(state, { code: "version_mismatch", retryTo: "probing" }, { info: event.info });
        }
        const next: Partial<SetupContext> = {
          flow: boardIsSetUp(event.info) ? "recovery" : "onboarding",
          hardwareUid,
          info: event.info,
          // Another board is plugged in: the first one joining late is not this one joining.
          ...(ctx.sentTo && ctx.sentTo !== hardwareUid ? { sentSessions: [], sentTo: null } : {}),
          // Nor does it have the first one's habit, page and networks; an install may have cleared them.
          ...(ctx.hardwareUid !== hardwareUid || ctx.flashed ? { home: null, homeError: null, local: null, localAck: null, networks: [] } : {}),
          sessionAttempts: 0,
        };
        // Without an account, for a board that is in one: nothing is touched, and it never
        // joins the account that happens to be signed in here.
        if (ctx.way === "local" && !canSetUpLocally(event.info)) return fail(state, { code: event.info.ready_for_tracking === true ? "board_in_account" : "needs_account", message: ctx.flashed ? "updated" : null, retryTo: null }, next);
        const read = { ...state, ctx: { ...ctx, ...next } };
        const tested = ctx.test !== null && ctx.test.board === hardwareUid && testPassed(ctx.test);
        if (tested || !hasTest(read.ctx)) return afterReading(read);
        // The wait for setup_info is over: its timer no longer counts.
        const test: PartsTest = { board: hardwareUid, clock: null, held: false, leaving: false, presses: 0, restarted: false };
        return { effects: [{ type: "startTest" }], state: go(read, "reading_board", { test, timerId: ctx.timerId + 1 }) };
      }
      if (event.type === "TEST_SIGNAL" && event.signal === "open" && ctx.test) return { effects: [], state: go(state, "testing") };
      if (event.type === "TEST_ENDED" && ctx.test) return afterReading(stay(state, { test: null }).state);
      if (event.type === "TIMEOUT") return fail(state, { code: "no_info", retryTo: "reading_board" });
      break;

    case "testing": {
      const { test } = ctx;
      if (!test) break;
      if (event.type === "TEST_READY") return stay(state, { test: { ...test, clock: event.clock } });
      if (event.type === "TEST_SIGNAL" && !test.leaving) {
        if (event.signal === "press") return stay(state, { test: { ...test, held: false, presses: Math.min(TEST_PRESSES, test.presses + 1) } });
        if (event.signal === "hold") return stay(state, { test: { ...test, held: true } });
        return event.signal === "restarted" ? stay(state, { test: { ...test, restarted: true } }) : stay(state);
      }
      if (event.type === "LEAVE_TEST" && !test.leaving) {
        return { effects: [{ type: "endTest" }], state: stay(state, { test: { ...test, leaving: true } }).state };
      }
      // Not asked for: the test broke off, so it says nothing about the board.
      if (event.type === "TEST_ENDED") return afterReading(stay(state, { test: test.leaving ? test : null }).state);
      break;
    }

    case "local_setup":
      if (event.type === "LOCAL_ENTERED") {
        const check = checkLocalEntry(event);
        if (!check.ok) return stay(state, { localError: { code: check.error, field: check.field } });
        return {
          // Saving again after "date_check" is the answer that the date is right.
          effects: [{ confirmDate: state.ctx.localError?.code === "date_check", settings: check.settings, type: "setUpLocally" }],
          state: go(state, "sending_local", { local: check.settings, localError: null }),
        };
      }
      if (event.type === "USE_ACCOUNT") return useAccount(state);
      break;

    case "sending_local":
      if (event.type === "LOCAL_DONE") return { effects: [{ type: "readHome" }], state: go(state, "checking_home", { localAck: event.ack }) };
      if (event.type === "LOCAL_FAILED") {
        const known = LOCAL_REFUSALS.has(event.reason ?? "") ? (event.reason as LocalSendError) : "send_failed";
        return { effects: [], state: go(state, "local_setup", { localError: { code: known, field: null } }) };
      }
      break;

    case "checking_home":
      if (event.type === "HOME") {
        const next = stay(state, { home: event.home }).state;
        if (!event.home || event.home.network) return { effects: [], state: go(next, "done", { homeError: null }) };
        return enterHomeWifi(next, null);
      }
      break;

    case "home_wifi":
      if (event.type === "NETWORKS" || event.type === "SCAN_FAILED" || event.type === "RESCAN") return onScan(state, event);
      if (event.type === "WIFI_ENTERED" && validateWifiEntry(event.ssid, event.password) === null) {
        const timerId = ctx.timerId + 1;
        return {
          effects: [
            { password: event.password, ssid: event.ssid, type: "joinHome" },
            { id: timerId, ms: HOME_JOIN_TIMEOUT_MS, type: "startTimer" },
          ],
          state: go(state, "joining_home", { attemptStarted: false, homeError: null, timerId }),
        };
      }
      if (event.type === "SKIP_HOME_WIFI") return { effects: [], state: go(state, "done", { homeError: null }) };
      break;

    case "joining_home":
      if (event.type === "BOARD_EVENT") return onHomeEvent(state, event.event);
      if (event.type === "PROVISION_REFUSED" || (event.type === "PROVISION_ACK" && !event.ack.accepted)) return enterHomeWifi(state, "no_answer");
      if (event.type === "TIMEOUT") return enterHomeWifi(state, "no_answer", [{ type: "cancelBoard" }]);
      if (event.type === "SKIP_HOME_WIFI") return enterHomeWifi(state, null, [{ type: "cancelBoard" }]);
      break;

    case "signing_in":
      if (event.type === "KEEP_WIFI") return keepWifi(state);
      if (event.type === "USE_NO_ACCOUNT" && ctx.info && canSetUpLocally(ctx.info)) return useNoAccount(state);
      if (event.type === "CHOOSE_AGAIN") return chooseAgain(state);
      break;

    case "creating_session":
      if (event.type === "SESSION_CREATED") {
        if (!ctx.hardwareUid) return fail(state, { code: "no_identity", retryTo: "reading_board" });
        if (!CLAIM_TOKEN_PATTERN.test(event.claimToken)) {
          return fail(state, { code: "claim_token_invalid", retryTo: "creating_session" });
        }
        return {
          effects: [{ hardwareUid: ctx.hardwareUid, sessionId: event.sessionId, type: "bind" }],
          state: go(state, "binding", { claimToken: event.claimToken, sessionId: event.sessionId }),
        };
      }
      if (event.type === "CLOUD_FAILED") {
        // A set-up board that is not in this account (design 1.2): its owner
        // removes it, or Start fresh makes it a new board. Nothing to retry.
        if (event.reason === "not_in_account") return fail(state, { code: "owned_by_other_account", retryTo: null });
        if (event.reason === "board_limit") return fail(state, { code: "board_limit", retryTo: "creating_session" });
        return fail(state, { code: "cloud_failed", message: event.message ?? null, retryTo: "creating_session" });
      }
      break;

    case "binding":
      if (event.type === "BOUND") return enterChoosingWifi(state, { wifiError: null });
      if (event.type === "CLOUD_FAILED") {
        if (ctx.sessionAttempts < MAX_SESSION_ATTEMPTS) return enter(state, "creating_session");
        return fail(state, { code: "bind_failed", message: event.message ?? null, retryTo: "creating_session" });
      }
      break;

    case "choosing_wifi":
      if (event.type === "KEEP_WIFI") return keepWifi(state);
      if (event.type === "NETWORKS" || event.type === "SCAN_FAILED" || event.type === "RESCAN") return onScan(state, event);
      if (event.type === "WIFI_ENTERED") {
        const error = validateWifiEntry(event.ssid, event.password);
        if (error) return stay(state, { wifiError: WIFI_ENTRY_MESSAGES[error] });
        if (!ctx.sessionId || !ctx.claimToken) return enter(state, "creating_session");
        const payload: ProvisionPayload = {
          claim_token: ctx.claimToken,
          onboarding_session_id: ctx.sessionId,
          schema_version: 1,
          wifi_password: event.password,
          wifi_ssid: event.ssid,
        };
        if (ctx.info?.hardware_profile) payload.hardware_profile_hint = ctx.info.hardware_profile;
        return {
          effects: [{ payload, type: "provision" }],
          state: go(state, "sending", {
            attemptStarted: false,
            boardEvent: null,
            provisionSent: true,
            sentSessions: [...ctx.sentSessions.filter((id) => id !== ctx.sessionId), ctx.sessionId],
            sentTo: ctx.hardwareUid,
            wifiError: null,
          }),
        };
      }
      break;

    case "sending":
      if (event.type === "PROVISION_ACK") {
        if (!event.ack.accepted) {
          return fail(state, { code: "provision_refused", message: event.ack.message ?? null, retryTo: "creating_session" });
        }
        const timerId = ctx.timerId + 1;
        const sessionId = ctx.sessionId as string;
        const effects: SetupEffect[] = [
          { sessionId, type: "markWaiting" },
          { sessionId, type: "watchSession" },
          { id: timerId, ms: BOARD_RESULT_TIMEOUT_MS, type: "startTimer" },
        ];
        // The claim token stays (in memory only) until a final outcome: a
        // refused password is retried with the same session and token.
        const waiting = go(state, "waiting_for_board", { timerId });
        // The board may have reported before its answer was read: apply that now.
        if (ctx.boardEvent) {
          const settled = onBoardEvent(waiting, ctx.boardEvent);
          return { effects: [...effects, ...settled.effects], state: settled.state };
        }
        return { effects, state: waiting };
      }
      if (event.type === "PROVISION_REFUSED") {
        return fail(state, { code: event.reason, message: event.message ?? null, retryTo: "creating_session" });
      }
      if (event.type === "BOARD_EVENT") {
        const started = ctx.attemptStarted || event.event.event === "wifi_connecting";
        const ending = event.event.event === "reverted" || event.event.event === "hotspot_reopened";
        if (ending && !started) return stay(state); // the attempt before
        // Keep the first decisive event; a later `reverted` must not hide it.
        return stay(state, { attemptStarted: started, boardEvent: ctx.boardEvent && isDecisive(ctx.boardEvent) ? ctx.boardEvent : event.event });
      }
      break;

    case "waiting_for_board":
      if (event.type === "BOARD_EVENT") {
        const next = event.event.event === "wifi_connecting" && !ctx.attemptStarted ? stay(state, { attemptStarted: true }).state : state;
        return onBoardEvent(next, event.event);
      }
      if (event.type === "SESSION_STATUS") {
        if (event.status.status === "claimed") return finish(state, event.sessionId ? { sessionId: event.sessionId } : {});
        if (event.status.status === "failed" || event.status.status === "expired" || event.status.status === "cancelled") {
          return fail(state, { code: `session_${event.status.status}`, message: event.status.lastError ?? null, retryTo: "creating_session" });
        }
        return stay(state);
      }
      if (event.type === "CHANGE_WIFI" && !ctx.linkLost) return checkClaim(state, true);
      // mark_waiting is idempotent and the watch still reports the result.
      if (event.type === "CLOUD_FAILED") return stay(state);
      // The board reverts by itself at its deadline.
      if (event.type === "TIMEOUT") return fail(state, { code: "no_result", retryTo: "creating_session" });
      break;

    case "checking_claim":
      if (event.type === "BOARD_EVENT" && event.event.event === "claimed") return finish(state, { boardEvent: event.event });
      if (event.type === "SESSION_STATUS" && event.status.status === "claimed") return finish(state, event.sessionId ? { sessionId: event.sessionId } : {});
      if (event.type === "CLAIMED_CHECKED" && event.checkId === ctx.accountCheckId) {
        if (event.sessionId) return finish(state, { sessionId: event.sessionId });
        // Not joined: the board drops its try, and a new session takes the new
        // details (the same one with the same details counts as a repeat).
        const again = enter(state, "creating_session", { boardEvent: null, boardTrying: false, sessionAttempts: 0 });
        return { effects: ctx.boardTrying ? [{ type: "cancelBoard" }, ...again.effects] : again.effects, state: again.state };
      }
      // Without an answer nothing is given up: the next try asks again.
      if (event.type === "CLOUD_FAILED" && event.step === "claimed") return fail(state, { code: "cloud_failed", message: event.message ?? null, retryTo: "creating_session" });
      break;

    case "checking_account":
      // Signed in to set up a board: another one that waits is offered, and doesn't come first.
      if (event.type === "UNFINISHED" && event.setup && ctx.way === "account" && !ctx.hardwareUid) {
        return { effects: [], state: go(state, firstScreen(ctx), { accountChecked: true, unfinished: event.setup }) };
      }
      if (event.type === "UNFINISHED") {
        return event.setup && namesNow(ctx, event.setup) ? startNaming(state, event.setup) : afterAccountCheck(state);
      }
      // The check could not be made: setup goes on as if there were nothing.
      if (event.type === "CLOUD_FAILED" && event.step === "find") return afterAccountCheck(state);
      break;

    case "checking_days":
      if (event.type === "DAYS_CHECKED" && event.restored === "ask") return stay(state, { daysChoice: "ask", habitError: null });
      if (event.type === "DAYS_KEPT") return { effects: [], state: go(state, "naming", { habitError: null }) };
      if ((event.type === "KEEP_BOARD_DAYS" || event.type === "BRING_DAYS_BACK") && ctx.sessionId && ctx.daysChoice === "ask") {
        const keep = event.type === "KEEP_BOARD_DAYS";
        return { effects: [{ sessionId: ctx.sessionId, type: keep ? "keepDays" : "restoreDays" }], state: go(state, "checking_days", { daysChoice: keep ? "keep" : "restore", habitError: null }) };
      }
      if (event.type === "DAYS_CHECKED") {
        return { effects: [], state: event.restored ? go(state, "done", { daysFromApp: event.restored === "app", daysRestored: true, habitError: null }) : go(state, "naming", { habitError: null }) };
      }
      if (event.type === "CLOUD_FAILED" && event.step === "restore") {
        const habitError = cloudHabitError(event, "finalize_failed");
        // Trying again cannot help: the habit step has the way on.
        return FINAL_HABIT_ERRORS.has(habitError.code) ? { effects: [], state: go(state, "naming", { habitError }) } : stay(state, { habitError });
      }
      if (event.type === "RETRY" && ctx.sessionId && ctx.habitError) {
        const again: SetupEffect =
          ctx.daysChoice === "keep"
            ? { sessionId: ctx.sessionId, type: "keepDays" }
            : { ...(ctx.daysChoice === null && (ctx.namingResumed || ctx.info?.standalone) ? { ask: true as const } : {}), sessionId: ctx.sessionId, type: "restoreDays" };
        return { effects: [again], state: go(state, "checking_days", { habitError: null }) };
      }
      break;

    case "naming":
      if (event.type === "HABIT_ENTERED") {
        // After a final refusal the same answer would come back: only "Continue without it".
        if (ctx.habitError && FINAL_HABIT_ERRORS.has(ctx.habitError.code)) return stay(state);
        const check = checkHabitEntry(event.habit);
        if (!check.ok) return stay(state, { habitError: { code: check.error, field: check.field, message: null } });
        return saveOrFinalize(state, check.habit);
      }
      // "Skip for now": what the board already runs, its own habit when it was
      // used without an account, else the defaults. A board that cannot do
      // Simple (the cloud said so) is finished with Goal, 3 days.
      if (event.type === "KEEP_DEFAULTS") {
        if (ctx.habitError && FINAL_HABIT_ERRORS.has(ctx.habitError.code)) return stay(state);
        return saveOrFinalize(state, suggestedHabit(ctx));
      }
      // "Not now" on an offered setup, or "Continue without it" after a final refusal.
      const finalError = ctx.habitError !== null && FINAL_HABIT_ERRORS.has(ctx.habitError.code);
      if (event.type === "SKIP_NAMING" && (ctx.namingResumed || finalError)) {
        const leave: Partial<SetupContext> = { ...NAMING_START, habit: null, namingResumed: false, sessionId: null };
        if (!ctx.namingResumed) {
          // This board's own habit step: the board is claimed, the app names it.
          // The refusal stays for the done screen's words.
          return { effects: [], state: go(state, "done", { ...leave, habitError: ctx.habitError }) };
        }
        // The first screen offers the habit again (not after a refusal: that
        // setup cannot be finished from here).
        const unfinished =
          ctx.sessionId && !finalError ? { deviceId: ctx.deviceId ?? "", hardwareUid: ctx.namingBoardUid, sessionId: ctx.sessionId } : null;
        const effects: SetupEffect[] = ctx.path ? [{ type: "close" }] : [];
        return { effects, state: go(state, firstScreen(ctx), { ...leave, hardwareUid: null, info: null, path: null, unfinished }) };
      }
      break;

    case "saving_habit":
      if (event.type === "HABIT_SAVED") {
        return {
          effects: [{ sessionId: event.sessionId, type: "finalizeSession" }],
          state: go(state, "finalizing", { deviceId: event.deviceId ?? ctx.deviceId, habitSaved: true, savedMode: event.saved ?? null }),
        };
      }
      if (event.type === "CLOUD_FAILED" && event.step === "save_habit") {
        const habitError = cloudHabitError(event, "save_failed");
        return {
          effects: [],
          state: go(state, "naming", { habitError, ...(habitError.code === "simple_unsupported" ? { simpleUnsupported: true } : {}) }),
        };
      }
      break;

    case "finalizing":
      if (event.type === "SESSION_FINALIZED") {
        return { effects: [], state: go(state, "done", { habitError: null, namingResumed: false }) };
      }
      if (event.type === "CLOUD_FAILED" && event.step === "finalize") {
        return { effects: [], state: go(state, "naming", { habitError: cloudHabitError(event, "finalize_failed") }) };
      }
      break;

    case "failed":
      // The board names a refused claim only in general; the session's
      // last_error says why (R2 3.11). Shown once it arrives.
      // The board's own refusal comes first; the session fills in only what
      // the board could not name.
      if (
        event.type === "SESSION_STATUS" &&
        state.failure &&
        CLAIM_FAILURE_CODES.has(state.failure.code) &&
        classifySessionRefusal(state.failure.message) === null &&
        event.status.status === "failed" &&
        event.status.lastError
      ) {
        return { effects: [], state: { ...state, failure: { ...state.failure, message: event.status.lastError } } };
      }
      // The board joined after the page gave up: on to the next step.
      if (event.type === "SESSION_STATUS" && event.status.status === "claimed" && state.failure?.retryTo === "creating_session" && ctx.signedIn) {
        return finish(state, event.sessionId ? { sessionId: event.sessionId } : {});
      }
      if (event.type === "OTHER_ACCOUNT" && ctx.info && !ctx.signedIn) return { effects: [], state: go(state, "signing_in", { attemptStarted: false, boardEvent: null, claimToken: null, provisionSent: false, sessionId: null }) };
      if (event.type === "RETRY" && state.failure?.retryTo) {
        const target = state.failure.retryTo;
        if (target === "creating_session" && ctx.sentSessions.length > 0) return checkClaim(state, state.failure.code === "no_result");
        return enter(state, target, target === "creating_session" ? { sessionAttempts: 0 } : {});
      }
      break;

    case "done":
      if (event.type === "CHANGE_HOME_WIFI" && ctx.home && !ctx.linkLost) return enterHomeWifi(state, null);
      // The board was read before it got its habit: from here on it is one that runs without an account.
      if (event.type === "USE_ACCOUNT" && ctx.localAck && ctx.info && ctx.accounts && !ctx.linkLost) {
        return useAccount(state, { info: { ...ctx.info, local: ctx.local, standalone: true, state: "Tracking" } });
      }
      break;
  }
  return stay(state);
}
