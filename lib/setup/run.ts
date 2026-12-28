// Wires the setup machine (machine.ts) to a board link, a flasher and,
// from S6, the cloud (Docs/plans/r5-browser-setup-design.md, 6), including
// the habit step of a new board (findUnfinished, saveHabit, finalizeSession).
//
// The runner owns the only mutable state: it reduces events, performs the
// effects the machine asks for, and feeds their results back as events. A view
// subscribes to snapshots and sends user events; it decides nothing.
//
// Besides the machine state a snapshot carries `fault`: the adapter's own
// reason for the last failure (for example `no_bootloader` behind a
// `probe_incomplete`), so the page can name the right next step.

import { detectAddOne } from "./firmware-plan";
import { initialSetupState, reduce } from "./machine";
import type { SetupEffect, SetupEvent, SetupState } from "./machine";
import { SetupCloudError } from "./types";
import type { BoardLink, FirmwareRelease, Flasher, ProbeResult, SetupCloud, TestSignal } from "./types";

export interface RunnerDevice {
  // Ends the adapter's work in flight (Start over); the next call waits for
  // the port to be released.
  abort?(): void;
  // Picks and opens the port (USB) or does nothing (demo).
  connect(): Promise<void>;
  flasher: Flasher;
  link: BoardLink;
  onDisconnect?(cb: () => void): () => void;
}

export interface RunnerOptions {
  browserSupported: boolean;
  // S6 (lib/setup/cloud.ts). Without it, cloud steps fail with `cloud_unavailable`.
  cloud?: SetupCloud | null;
  device: RunnerDevice;
  // Reads the adapter's reason from a thrown error (usbFaultOf for USB).
  faultOf?: (error: unknown) => string | null;
  // Milliseconds since 1970: the time a board without an account is given.
  now?: () => number;
  path?: "usb" | "demo";
  accounts?: boolean; // false: this page and its release have no server
  release: FirmwareRelease | null;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface RunnerSnapshot {
  fault: string | null;
  state: SetupState;
}

export interface SetupRunner {
  // The user's choices on the plan step.
  // confirmed: the answer to "This is already your board. Keep its days?".
  accept(choice: { confirmed?: boolean; erase: boolean; reinstall?: boolean }): void;
  cancel(): void;
  dispose(): void;
  retry(): void;
  send(event: SetupEvent): void;
  snapshot(): RunnerSnapshot;
  // Starts from the Connect click: the port picker needs that click.
  start(): void;
  subscribe(cb: (snapshot: RunnerSnapshot) => void): () => void;
}

// What a board without an account takes in place of a claim token.
export const HOME_NETWORK_TOKEN = "addone-home-network";

// A board joining its saved Wi-Fi can't scan: it refuses, or says "no networks".
// Measured on a real board: the list came 20 seconds after its start. So the
// page asks again: soon after a refusal, and after an empty list once the board
// no longer repeats that one (it keeps its last list for 10 seconds). This long
// in all; then the page says what the last answer was.
export const SCAN_REPEAT_MS = 5_000;
export const SCAN_EMPTY_REPEAT_MS = 10_500;
export const SCAN_ASK_FOR_MS = 32_000;
const SCAN_QUICK_MS = 5_000;

// States after the board's claim, and the first screen (nothing in flight).
const NAMING_STATES: ReadonlySet<string> = new Set(["checking_days", "naming", "saving_habit", "finalizing"]);
const AFTER_CLAIM: ReadonlySet<string> = new Set(["local_setup", "sending_local", "checking_home", "home_wifi", "joining_home", "done", "checking_days", "naming", "saving_habit", "finalizing", "checking_account", "choose_path"]);

const EMPTY_PROBE: ProbeResult = { bootLines: [], info: null, partitionTable: null, storage: null };

function cloudFailure(error: unknown): { message?: string; reason?: string } {
  return {
    message: error instanceof Error ? error.message : undefined,
    reason: error instanceof SetupCloudError ? error.reason : undefined,
  };
}

// The board's own error code on a refused command.
function boardErrorOf(error: unknown): string | null {
  const code = error instanceof Error && "boardError" in error ? (error as { boardError: unknown }).boardError : null;
  return typeof code === "string" ? code : null;
}

export function createSetupRunner(options: RunnerOptions): SetupRunner {
  const { device } = options;
  const faultOf = options.faultOf ?? (() => null);
  const setTimer = options.setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let state: SetupState = initialSetupState();
  let fault: string | null = null;
  // Bumped when START, RETRY or CANCEL really moves the machine: results of
  // work begun before are dropped (a late "disconnected" from the failed
  // attempt must not fail the retry). A stray START or RETRY the machine
  // ignores (say, during flashing) bumps nothing, so the work in flight still
  // reports.
  let epoch = 0;
  // An AddOne sign seen by an earlier probe of this run. A write that failed
  // part way leaves no app to answer, but the storage is still the user's
  // (design 4.3): the retry probe is read with that sign.
  let rememberedSign: { chipId: string | null; version: string | null } | null = null;
  // The newest scan: an older one stops asking.
  let scanRun = 0;
  const timers = new Set<unknown>();
  const subscribers = new Set<(snapshot: RunnerSnapshot) => void>();
  const queue: SetupEvent[] = [];
  let draining = false;
  let unwatch: (() => void) | null = null;

  const snapshot = (): RunnerSnapshot => ({ fault, state });
  const publish = () => {
    const current = snapshot();
    for (const cb of [...subscribers]) cb(current);
  };

  function clearTimers() {
    for (const handle of timers) clearTimer(handle);
    timers.clear();
  }

  function send(event: SetupEvent) {
    queue.push(event);
    if (draining) return;
    draining = true;
    try {
      while (queue.length > 0) {
        let next = queue.shift() as SetupEvent;
        if (next.type === "PROBED") next = { ...next, probe: withRememberedSign(next.probe) };
        const before = state.name;
        // Start over ends the cloud session too (the app does the same), so
        // a board still holding its claim is refused instead of finishing.
        // A claimed session (the habit step) is not cancelled: the board is in the account.
        // "Done, keep my Wi-Fi" leaves the same way: its session is not needed.
        const leaves = next.type === "CANCEL" || next.type === "KEEP_WIFI";
        const sessionToCancel = leaves && !AFTER_CLAIM.has(before) ? state.ctx.sessionId : null;
        const result = reduce(state, next);
        const restarted = (leaves || next.type === "START" || next.type === "RETRY") && result.state.name !== before;
        // A sign-out that sends the person back to sign in: cloud work begun
        // for the old sign-in (a session being made or bound) must not report
        // into the next one, which may be another account.
        const backToSignIn = result.state.name === "signing_in" && before !== "signing_in";
        if (backToSignIn && !restarted) {
          epoch += 1;
          unwatch?.();
          unwatch = null;
        }
        if (restarted) {
          epoch += 1;
          fault = null;
          // Start over: stop the adapter's work before the close (and any
          // setup_cancel) queue behind it.
          if (leaves) device.abort?.();
          // A retry starts a new session: the old one's watch ends here.
          unwatch?.();
          unwatch = null;
          if (next.type !== "RETRY") {
            rememberedSign = null;
            clearTimers();
          }
          if (sessionToCancel) void options.cloud?.cancelSession?.(sessionToCancel).catch(() => undefined);
        }
        state = result.state;
        // Claimed (done, or on to the habit): the session needs no more watching.
        if (state.name === "done" || state.name === "checking_days" || state.name === "naming") {
          unwatch?.();
          unwatch = null;
          clearTimers();
        }
        publish();
        const startedIn = epoch;
        if (result.effects.length > 0) void performAll(result.effects, startedIn);
      }
    } finally {
      draining = false;
    }
  }

  function withRememberedSign(probe: ProbeResult): ProbeResult {
    // Not a sign of the board connected now, if that is another one.
    const chipId = probe.chipId ?? null;
    if (probe.partitionTable && rememberedSign && rememberedSign.chipId !== chipId) rememberedSign = null;
    const sign = detectAddOne(probe.bootLines);
    const version = (typeof probe.info?.firmware_version === "string" && probe.info.firmware_version) || sign.version;
    if (sign.seen || version) {
      rememberedSign = { chipId, version: version || null };
      return probe;
    }
    if (!rememberedSign || !probe.partitionTable) return probe;
    const line = rememberedSign.version ? `AddOne firmware ${rememberedSign.version}` : JSON.stringify({ type: "qa_response" });
    return { ...probe, bootLines: [...probe.bootLines, line] };
  }

  // Sends an event only if no START, RETRY or CANCEL moved the machine since the work began.
  const sendFrom = (startedIn: number) => (event: SetupEvent) => {
    if (startedIn === epoch) send(event);
  };

  async function performAll(effects: SetupEffect[], startedIn: number) {
    for (const effect of effects) {
      try {
        await perform(effect, sendFrom(startedIn), (error) => {
          if (startedIn === epoch) fault = faultOf(error);
          return startedIn === epoch ? fault : null;
        }, startedIn);
      } catch {
        // perform() turns every expected failure into an event; anything else
        // must not stop the next effect (close, timers).
      }
    }
  }

  // `noteFault` records the adapter's reason (only for current work) and returns it.
  async function perform(
    effect: SetupEffect,
    emit: (event: SetupEvent) => void,
    noteFault: (error: unknown) => string | null,
    startedIn: number,
  ): Promise<void> {
    const cloud = options.cloud ?? null;
    switch (effect.type) {
      case "openLink":
        try {
          await device.connect();
          emit({ type: "CONNECTED" });
        } catch (error) {
          emit({ reason: noteFault(error) ?? "connect_failed", type: "CONNECT_FAILED" });
        }
        return;
      case "probe":
        try {
          emit({ probe: await device.flasher.probe(), type: "PROBED" });
        } catch (error) {
          if (noteFault(error) === "disconnected") return emit({ type: "DISCONNECTED" });
          // Nothing read means nothing decided: the machine asks for a retry.
          emit({ probe: EMPTY_PROBE, type: "PROBED" });
        }
        return;
      case "flash":
        try {
          await device.flasher.flash(effect.plan, { erase: effect.erase }, (fraction) => emit({ fraction, type: "FLASH_PROGRESS" }));
          emit({ type: "FLASH_DONE" });
        } catch (error) {
          if (noteFault(error) === "disconnected") return emit({ type: "DISCONNECTED" });
          emit({ reason: faultOf(error) ?? "write_failed", type: "FLASH_FAILED" });
        }
        return;
      case "readInfo":
        try {
          emit({ info: await device.link.open(), type: "INFO" });
        } catch (error) {
          if (noteFault(error) === "disconnected") return emit({ type: "DISCONNECTED" });
          // The adapter has given up already: end the wait now instead of at
          // the timer.
          if (startedIn === epoch && state.name === "reading_board") emit({ timerId: state.ctx.timerId, type: "TIMEOUT" });
        }
        return;
      case "startTimer": {
        // The effects before it took a while, and the wait is over already.
        if (startedIn !== epoch || state.name === "done" || NAMING_STATES.has(state.name)) return;
        const handle = setTimer(() => {
          timers.delete(handle);
          emit({ timerId: effect.id, type: "TIMEOUT" });
        }, effect.ms);
        timers.add(handle);
        return;
      }
      case "startTest": {
        const { link } = device;
        const signal = (heard: TestSignal) => emit({ signal: heard, type: "TEST_SIGNAL" });
        try {
          const clock = (await link.startTest?.(Math.floor((options.now ?? Date.now)() / 1000), signal)) ?? null;
          emit(clock ? { clock, type: "TEST_READY" } : { type: "TEST_ENDED" });
        } catch (error) {
          if (noteFault(error) === "disconnected") return emit({ type: "DISCONNECTED" });
          emit({ type: "TEST_ENDED" }); // never in the way of the setup
        }
        return;
      }
      case "endTest":
        try {
          await device.link.endTest?.();
        } catch (error) {
          if (noteFault(error) === "disconnected") return emit({ type: "DISCONNECTED" });
        }
        emit({ type: "TEST_ENDED" });
        return;
      case "scan": {
        const asking = () => startedIn === epoch && state.ctx.scan === "scanning" && (state.name === "choosing_wifi" || state.name === "home_wifi");
        // The effects before it took a while, and the scan is not asked for any
        // more: it must not take the place of a newer one.
        if (!asking()) return;
        const run = (scanRun += 1);
        const wanted = () => run === scanRun && asking();
        for (let waited = 0, pause = 0; ; ) {
          const askedAt = (options.now ?? Date.now)();
          try {
            const networks = await device.link.scanNetworks();
            // A newer scan reports for itself.
            if (run !== scanRun) return;
            pause = SCAN_EMPTY_REPEAT_MS;
            if (networks.length > 0 || waited + pause > SCAN_ASK_FOR_MS || !wanted()) return emit({ networks, type: "NETWORKS" });
          } catch (error) {
            // No list is not an error: the page asks for the name instead. A
            // refusal is not recorded as the page's fault (it would colour a
            // later failure message); a pulled cable is reported by onDisconnect.
            const lost = faultOf(error) === "disconnected";
            if (lost) noteFault(error);
            if (run !== scanRun) return;
            const refused = boardErrorOf(error);
            // Only a quick refusal: a scan that ran out of time would do so again.
            const quick = (options.now ?? Date.now)() - askedAt < SCAN_QUICK_MS;
            pause = SCAN_REPEAT_MS;
            if (lost || !refused || refused === "not_available" || !quick || waited + pause > SCAN_ASK_FOR_MS || !wanted()) {
              return emit({ ...(refused ? { reason: refused } : {}), type: "SCAN_FAILED" });
            }
          }
          waited += pause;
          await new Promise<void>((resolve) => setTimer(resolve, pause));
          // Another step, or another run, by now.
          if (!wanted()) return;
        }
      }
      case "setUpLocally":
        try {
          const ack = await device.link.setUpLocally(effect.settings, Math.floor((options.now ?? Date.now)() / 1000), effect.confirmDate);
          emit({ ack, type: "LOCAL_DONE" });
        } catch (error) {
          if (noteFault(error) === "disconnected") return emit({ type: "DISCONNECTED" });
          emit({ reason: boardErrorOf(error), type: "LOCAL_FAILED" });
        }
        return;
      case "provision":
        try {
          emit({ ack: await device.link.provision(effect.payload), type: "PROVISION_ACK" });
        } catch (error) {
          if (noteFault(error) === "disconnected") return emit({ type: "DISCONNECTED" });
          emit({ reason: faultOf(error) ?? "provision_failed", type: "PROVISION_REFUSED" });
        }
        return;
      case "readHome":
        try {
          emit({ home: await device.link.readHome(), type: "HOME" });
        } catch (error) {
          if (noteFault(error) === "disconnected") return emit({ type: "DISCONNECTED" });
          emit({ home: null, type: "HOME" });
        }
        return;
      case "joinHome":
        // The same command as an account's setup, with words that mean "no
        // account, no server" (kHomeClaimToken in firmware/src/home_page.h).
        return perform({
          payload: {
            claim_token: HOME_NETWORK_TOKEN,
            onboarding_session_id: globalThis.crypto.randomUUID(),
            schema_version: 1,
            wifi_password: effect.password,
            wifi_ssid: effect.ssid,
          },
          type: "provision",
        }, emit, noteFault, startedIn);
      case "createSession":
        if (!cloud) return emit({ message: "cloud_unavailable", step: "create", type: "CLOUD_FAILED" });
        try {
          const context = { hardwareProfile: state.ctx.info?.hardware_profile ?? null, hardwareUid: state.ctx.hardwareUid };
          emit({ ...(await cloud.createSession(effect.flow, context)), type: "SESSION_CREATED" });
        } catch (error) {
          emit({ ...cloudFailure(error), step: "create", type: "CLOUD_FAILED" });
        }
        return;
      case "bind":
        if (!cloud) return emit({ message: "cloud_unavailable", sessionId: effect.sessionId, step: "bind", type: "CLOUD_FAILED" });
        try {
          await cloud.bind(effect.sessionId, effect.hardwareUid);
          emit({ sessionId: effect.sessionId, type: "BOUND" });
        } catch (error) {
          emit({ ...cloudFailure(error), sessionId: effect.sessionId, step: "bind", type: "CLOUD_FAILED" });
        }
        return;
      case "markWaiting":
        if (!cloud) return;
        try {
          await cloud.markWaiting(effect.sessionId);
        } catch (error) {
          emit({ ...cloudFailure(error), sessionId: effect.sessionId, step: "mark_waiting", type: "CLOUD_FAILED" });
        }
        return;
      case "findUnfinished":
        // No way to ask: nothing to finish, setup goes on.
        // checkId: the machine drops an answer to any check but its last one
        // (a sign-out and sign-in in between, a second check).
        if (!cloud?.findUnfinishedSetup) return emit({ checkId: effect.checkId, setup: null, type: "UNFINISHED" });
        try {
          emit({ checkId: effect.checkId, setup: await cloud.findUnfinishedSetup(effect.hardwareUid), type: "UNFINISHED" });
        } catch (error) {
          emit({ ...cloudFailure(error), checkId: effect.checkId, step: "find", type: "CLOUD_FAILED" });
        }
        return;
      case "checkOwner":
        if (!cloud?.ownsBoard) return emit({ hardwareUid: effect.hardwareUid, own: null, type: "OWNER" });
        try {
          emit({ hardwareUid: effect.hardwareUid, own: await cloud.ownsBoard(effect.hardwareUid), type: "OWNER" });
        } catch (error) {
          const failure = cloudFailure(error);
          if (failure.reason === "signed_out") return emit({ ...failure, step: "owner", type: "CLOUD_FAILED" });
          emit({ hardwareUid: effect.hardwareUid, own: null, type: "OWNER" });
        }
        return;
      case "restoreDays":
        if (!cloud?.restoreDays) return emit({ restored: false, sessionId: effect.sessionId, type: "DAYS_CHECKED" });
        try {
          emit({ restored: await cloud.restoreDays(effect.sessionId, { ask: effect.ask === true }), sessionId: effect.sessionId, type: "DAYS_CHECKED" });
        } catch (error) {
          emit({ ...cloudFailure(error), sessionId: effect.sessionId, step: "restore", type: "CLOUD_FAILED" });
        }
        return;
      case "keepDays":
        if (!cloud?.keepDays) return emit({ message: "cloud_unavailable", sessionId: effect.sessionId, step: "restore", type: "CLOUD_FAILED" });
        try {
          await cloud.keepDays(effect.sessionId);
          emit({ sessionId: effect.sessionId, type: "DAYS_KEPT" });
        } catch (error) {
          emit({ ...cloudFailure(error), sessionId: effect.sessionId, step: "restore", type: "CLOUD_FAILED" });
        }
        return;
      case "saveHabit":
        if (!cloud?.saveHabit) return emit({ message: "cloud_unavailable", sessionId: effect.sessionId, step: "save_habit", type: "CLOUD_FAILED" });
        try {
          const saved = await cloud.saveHabit(effect.sessionId, effect.habit, effect.dayReset);
          emit({ deviceId: saved.deviceId, ...(saved.saved ? { saved: saved.saved } : {}), sessionId: effect.sessionId, type: "HABIT_SAVED" });
        } catch (error) {
          emit({ ...cloudFailure(error), sessionId: effect.sessionId, step: "save_habit", type: "CLOUD_FAILED" });
        }
        return;
      case "finalizeSession":
        if (!cloud?.finalizeSession) return emit({ message: "cloud_unavailable", sessionId: effect.sessionId, step: "finalize", type: "CLOUD_FAILED" });
        try {
          await cloud.finalizeSession(effect.sessionId);
          emit({ sessionId: effect.sessionId, type: "SESSION_FINALIZED" });
        } catch (error) {
          emit({ ...cloudFailure(error), sessionId: effect.sessionId, step: "finalize", type: "CLOUD_FAILED" });
        }
        return;
      case "findClaimed":
        try {
          emit({ checkId: effect.checkId, sessionId: (await cloud?.findClaimed?.(effect.sessionIds)) ?? null, type: "CLAIMED_CHECKED" });
        } catch (error) {
          emit({ ...cloudFailure(error), checkId: effect.checkId, step: "claimed", type: "CLOUD_FAILED" });
        }
        return;
      case "watchSession":
        if (!cloud || state.name === "done" || state.name === "checking_days" || state.name === "naming") return;
        unwatch?.();
        unwatch = cloud.watchSession(
          effect.sessionId,
          (status, sessionId) => emit({ ...(sessionId ? { sessionId } : {}), status, type: "SESSION_STATUS" }),
          state.ctx.sentSessions.filter((id) => id !== effect.sessionId),
        );
        return;
      case "cancelBoard":
        await device.link.cancel().catch(() => undefined);
        return;
      case "close":
        await device.link.close().catch(() => undefined);
        return;
    }
  }

  const stopDisconnect =
    device.onDisconnect?.(() => {
      fault = "disconnected";
      send({ type: "DISCONNECTED" });
    }) ?? null;
  const stopEvents = device.link.onEvent((event) => send({ event, type: "BOARD_EVENT" }));

  return {
    accept(choice) {
      send({ confirmed: choice.confirmed, erase: choice.erase, reinstall: choice.reinstall, type: "PLAN_ACCEPTED" });
    },
    cancel() {
      send({ type: "CANCEL" });
    },
    dispose() {
      scanRun += 1;
      clearTimers();
      unwatch?.();
      stopDisconnect?.();
      stopEvents();
      subscribers.clear();
    },
    retry() {
      send({ type: "RETRY" });
    },
    send,
    snapshot,
    start() {
      send({ accounts: options.accounts, browserSupported: options.browserSupported, path: options.path ?? "usb", release: options.release, type: "START" });
    },
    subscribe(cb) {
      subscribers.add(cb);
      cb(snapshot());
      return () => subscribers.delete(cb);
    },
  };
}
