// Command round-trip: the one lifecycle every app -> board command follows.
//
//   resolve the target device -> record its base revision -> show a pending mirror ->
//   send the command -> wait for the board to confirm (cloud snapshot and/or command row) ->
//   clear connectivity / conflict marks -> settle in the background -> drop the pending mirror.
//
// This module owns that lifecycle and nothing else. It imports no React, React Native,
// Supabase, zustand or Expo code: everything it touches arrives through `DeviceCommandPorts`,
// and everything it decides is returned as a typed `DeviceCommandOutcome`. The hook in
// `hooks/use-devices.ts` supplies the adapters and turns outcomes back into UI messages.

import { createTodayToggleSession, getDayStateByLocalDate, isSameHabit } from "@/lib/device-history-view";
import type { AddOneDevice, PendingDeviceMirrorState, TodayToggleSession } from "@/types/addone";

export const DEVICE_COMMAND_WAIT_TIMEOUT_MS = 12_000;
export const DAY_TOGGLE_CONFIRM_TIMEOUT_MS = 5_000;
export const DAY_TOGGLE_BACKGROUND_CONFIRM_TIMEOUT_MS = 15_000;
export const DAY_TOGGLE_COMMAND_APPLIED_GRACE_MS = 1_200;
export const DAY_TOGGLE_REFRESH_FALLBACK_TIMEOUT_MS = 8_000;
export const LIVE_WAIT_CACHE_POLL_MS = 100;
export const LIVE_WAIT_REFRESH_MS = 1_500;
/** The first look after sending. Earlier no board can have answered, and its live message comes by itself. */
export const LIVE_WAIT_FIRST_REFRESH_MS = 600;
/** Between two looks at the command's own row, each a request. */
export const COMMAND_STATUS_POLL_MS = 300;
/** The same for a check-in, which its snapshot confirms: the row matters only when that is late. */
export const DAY_TOGGLE_STATUS_POLL_MS = 1_000;

// The board and the RPC layer report a stale base revision with this text. It is the wire
// format today; this is the only place that reads it.
const REVISION_CONFLICT_TEXT = "Runtime revision conflict";

export type ConnectivityIssuePhase = "checking" | "confirmed";

export type DeviceCommandPorts = {
  devices: {
    /** The device as the UI shows it right now (pending mirror and toggle session applied). */
    displayed(deviceId?: string | null): AddOneDevice | null;
    /** The target device; `fresh` loads from the network first, otherwise the current render's copy. */
    resolve(deviceId: string | null | undefined, options: { fresh: boolean }): Promise<AddOneDevice | null>;
    /**
     * The target device if the last answer is recent, nothing newer is known to be on the way, and
     * the board is live. Null: ask the network. A command sent on it that turns out to be based on
     * an older state is refused by the board and sent once more.
     */
    recent?(deviceId?: string | null): AddOneDevice | null;
    /** Latest locally cached copy of exactly this device. Cheap; polled while waiting. */
    peek(deviceId: string): AddOneDevice | null;
    /** Network read of exactly this device; the last look before a wait gives up. */
    fetch(deviceId: string): Promise<AddOneDevice | null>;
    /** Ask for the cached devices to be reloaded. */
    invalidate(): Promise<void>;
  };
  commands: {
    fetchStatus(commandId: string): Promise<{ last_error?: string | null; status: string }>;
    /** Ask the board to publish a fresh runtime snapshot. */
    requestSnapshot(deviceId: string): Promise<{ commandId: string | null }>;
  };
  clock: {
    now(): number;
    sleep(ms: number): Promise<void>;
  };
  overlay: {
    clearConflictRecovery(deviceId: string): void;
    clearConnectivityIssue(deviceId: string): void;
    clearPendingMirror(deviceId: string): void;
    clearToggleSession(deviceId: string): void;
    markConflictRecovery(deviceId: string, runtimeRevision?: number): void;
    markConnectivityIssue(deviceId: string, phase?: ConnectivityIssuePhase): void;
    markToggleSessionAwaitingConfirmation(deviceId: string): void;
    markToggleSessionConfirmed(deviceId: string, confirmedAt: number): void;
    setPendingMirror(deviceId: string, state: PendingDeviceMirrorState): void;
    setToggleSession(deviceId: string, session: TodayToggleSession): void;
  };
  newId(): string;
  trace?(traceId: string, startedAt: number, stage: string): void;
  warn?(message: string, detail?: unknown): void;
};

/**
 * One lane per device: tasks run one after another, and only the newest started task owns the
 * lane. A task that has not settled by the deadline is abandoned: the lane moves on, and the
 * abandoned task stops being current, so it can no longer touch what the next task owns.
 */
export type DeviceCommandLanes = {
  isCurrent(key: string, ticket: number): boolean;
  /**
   * The newest today-toggle intent requested per lane that has not been released yet. It lives
   * with the lanes, not with a runner, because every hook instance builds its own runner but
   * all of them share the lanes.
   */
  pendingIntents: Map<string, { desiredState: boolean }>;
  run<T>(key: string, task: (ticket: number) => Promise<T>, hooks?: { onRelease?(): void }): Promise<T>;
};

export const DEVICE_COMMAND_LANE_DEADLINE_MS = 90_000;
const MAX_REMEMBERED_IDLE_LANES = 32;

export function createDeviceCommandLanes(
  options: {
    deadlineMs?: number;
    /** Run `fire` after `ms`; the returned function cancels it. Defaults to setTimeout / clearTimeout. */
    schedule?: (ms: number, fire: () => void) => () => void;
  } = {},
): DeviceCommandLanes {
  const deadlineMs = options.deadlineMs ?? DEVICE_COMMAND_LANE_DEADLINE_MS;
  const schedule =
    options.schedule ??
    ((ms: number, fire: () => void) => {
      const handle = setTimeout(fire, ms);
      return () => clearTimeout(handle);
    });
  const tails = new Map<string, Promise<void>>();
  const currentTicket = new Map<string, number>();
  let nextTicket = 1;

  // Idle lanes keep their last ticket so leftover background work can still tell it is current.
  // Forget the longest-idle ones once there are more than a handful.
  const pruneIdleLanes = () => {
    for (const key of currentTicket.keys()) {
      if (currentTicket.size <= MAX_REMEMBERED_IDLE_LANES) {
        return;
      }
      if (!tails.has(key)) {
        currentTicket.delete(key);
      }
    }
  };

  return {
    isCurrent: (key, ticket) => currentTicket.get(key) === ticket,
    pendingIntents: new Map(),
    run(key, task, hooks) {
      const ticket = nextTicket;
      nextTicket += 1;
      const previous = tails.get(key) ?? Promise.resolve();
      let release: () => void = () => undefined;
      const tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      tails.set(key, tail);

      let cancelDeadline: () => void = () => undefined;
      const result = previous.then(() => {
        currentTicket.delete(key);
        currentTicket.set(key, ticket);
        cancelDeadline = schedule(deadlineMs, release);
        return task(ticket);
      });
      const settled = () => {
        cancelDeadline();
        release();
      };
      result.then(settled, settled);
      void tail.then(() => {
        if (tails.get(key) === tail) {
          tails.delete(key);
        }
        try {
          hooks?.onRelease?.();
        } finally {
          pruneIdleLanes();
        }
      });
      return result;
    },
  };
}

export type DeviceCommandFailure =
  | { code: "no_device" | "device_offline" | "board_date_missing" | "board_date_changed" | "habit_changed" }
  /** The lane gave up on this command (it outlived the lane deadline) before it was sent. */
  | { code: "superseded" }
  /** The RPC, or a device read the lifecycle depends on, threw. `cause` is the original error. */
  | { cause: unknown; code: "request_failed" }
  /** The command row ended failed or cancelled. `detail` is the board's own reason, if it gave one. */
  | { code: "command_rejected"; detail: string | null; seenBy: "snapshot" | "command" };

/** Which round-trip a problem belongs to: the command itself, or a snapshot refresh run on its behalf. */
export type DeviceCommandPhase = "command" | "snapshot_refresh";

/** `attempts` on every outcome is the number of times the command was sent to the cloud. */
export type DeviceCommandProblem =
  /** Sent, but the board did not confirm in time. */
  | { attempts: number; deviceId: string; phase: DeviceCommandPhase; status: "unconfirmed" }
  /** The board refused the command because its base revision was stale. */
  | { attempts: number; deviceId: string | null; failure: DeviceCommandFailure; phase: DeviceCommandPhase; status: "conflict" }
  | { attempts: number; deviceId: string | null; failure: DeviceCommandFailure; phase: DeviceCommandPhase; status: "failed" };

export type DeviceCommandOutcome<TReceipt = unknown> =
  | {
      attempts: number;
      /** `not_required`: the command declared that this send needs no board confirmation. */
      confirmedBy: "snapshot" | "command" | "not_required";
      device: AddOneDevice | null;
      deviceId: string;
      /** Set when the first signal to settle failed and the other one confirmed. */
      fallbackFrom: "snapshot" | "command" | null;
      receipt: TReceipt;
      status: "confirmed";
    }
  | DeviceCommandProblem;

export type TodayToggleOutcome =
  | {
      attempts: number;
      /** `command`: the board applied it; the cloud snapshot is still catching up in the background. */
      confirmedBy: "snapshot" | "command";
      desiredState: boolean;
      deviceId: string;
      localDate: string;
      status: "confirmed";
    }
  | DeviceCommandProblem;

export type DeviceCommandSent<TReceipt> = {
  commandId?: string | null;
  /** Replaces the plan's mirror when this try sent something else than planned. */
  mirrorState?: PendingDeviceMirrorState | null;
  receipt: TReceipt;
};

export type DeviceCommandPlan<TReceipt> = {
  /** Defaults to the target device's current runtime revision. */
  baseRevision?: number;
  /** `refreshed`: the board as it is now, on the retry after a revision conflict. */
  send(context: { baseRevision: number; deviceId: string; refreshed?: AddOneDevice }): Promise<DeviceCommandSent<TReceipt>>;
  confirm: {
    connectivityIssuePhase?: ConnectivityIssuePhase;
    /** What "the board took it" looks like in a cloud snapshot. */
    matches(device: AddOneDevice, sent: DeviceCommandSent<TReceipt>): boolean;
    /** Return false when this send needs no confirmation (for example nothing was queued). */
    required?(sent: DeviceCommandSent<TReceipt>): boolean;
    /** Default true: the snapshot must also carry a revision above the base revision. */
    requireRevisionAdvance?: boolean;
    /** `snapshot_or_command` also accepts the command row turning `applied`. Default `snapshot`. */
    signals?: "snapshot" | "snapshot_or_command";
    timeoutMs?: number;
  };
  /** Retry once with the board's newer revision when the board reports a revision conflict. */
  retryOnConflict?: boolean;
  mirror?: {
    /**
     * When the pending mirror is dropped after a snapshot confirms:
     * `on_confirm` (default) immediately, `by_read_model` never (the device list drops it once the
     * snapshot matches), or after a background `settle` wait.
     */
    release?: "on_confirm" | "by_read_model" | { settle(device: AddOneDevice): boolean; timeoutMs: number };
    /** `send` (default) shows the mirror before sending; `command_confirmed` only once the command row applied. */
    showFrom?: "send" | "command_confirmed";
    state: PendingDeviceMirrorState | null;
  };
};

export type DeviceCommandRequest<TReceipt> = {
  target: {
    deviceId?: string | null;
    /**
     * Default true: resolve the device from the network before sending. `unless_recent`: only when
     * there is no recent answer (`devices.recent`). For commands that don't build on a revision.
     */
    fresh?: boolean | "unless_recent";
    requireLive: boolean | ((device: AddOneDevice) => boolean);
  };
  plan(device: AddOneDevice): DeviceCommandPlan<TReceipt>;
};

export type SnapshotRefreshRequest = {
  connectivityIssuePhase?: ConnectivityIssuePhase;
  deviceId?: string | null;
  timeoutMs?: number;
};

export type TodayToggleRequest = {
  deviceId?: string | null;
  onConfirmed?(confirmed: { desiredState: boolean; deviceId: string; localDate: string }): void;
  send(command: {
    baseRevision: number;
    clientEventId: string;
    desiredState: boolean;
    deviceId: string;
    localDate: string;
  }): Promise<{ commandId?: string | null }>;
};

export type DeviceCommandRunner = {
  /** Ask the board for a fresh snapshot and wait for it to land. */
  refreshSnapshot(request?: SnapshotRefreshRequest): Promise<DeviceCommandOutcome<null>>;
  run<TReceipt>(request: DeviceCommandRequest<TReceipt>): Promise<DeviceCommandOutcome<TReceipt>>;
  /**
   * Flip today's state. Toggles for one device run strictly one after another, and each one
   * carries the intent ("done" / "not done") the user had when they tapped.
   */
  toggleToday(request: TodayToggleRequest): Promise<TodayToggleOutcome>;
};

type SignalResult =
  | { device: AddOneDevice | null; ok: true }
  | { ok: false; reason: "timeout" }
  | { detail: string | null; ok: false; reason: "rejected"; seenBy: "snapshot" | "command" }
  | { cause: unknown; ok: false; reason: "error" };

type SnapshotWait = {
  baseRevision: number;
  commandId?: string | null;
  connectivityIssuePhase?: ConnectivityIssuePhase;
  markConnectivityIssueOnTimeout?: boolean;
  matches(device: AddOneDevice): boolean;
  readCommandFailureOnTimeout?: boolean;
  requireRevisionAdvance: boolean;
  timeoutMs: number;
};

function isRevisionConflictText(text: string | null | undefined) {
  return typeof text === "string" && text.includes(REVISION_CONFLICT_TEXT);
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function todayLocalDate(device: AddOneDevice) {
  return device.dateGrid?.[device.today.weekIndex]?.[device.today.dayIndex] ?? null;
}

export function createDeviceCommandRunner(ports: DeviceCommandPorts, lanes: DeviceCommandLanes): DeviceCommandRunner {
  const { clock, overlay } = ports;
  const warn = (message: string, detail?: unknown) => ports.warn?.(message, detail);

  const invalidateQuietly = async () => {
    try {
      await ports.devices.invalidate();
    } catch (error) {
      warn("Device list refresh failed", error);
    }
  };

  // Fire-and-forget work must never reject, and must always release what it holds.
  const inBackground = (label: string, work: () => Promise<void>, release?: () => void) => {
    void (async () => {
      try {
        await work();
      } catch (error) {
        warn(label, error);
      } finally {
        if (release) {
          try {
            release();
          } catch (error) {
            warn(label, error);
          }
        }
      }
    })();
  };

  const problemFromFailure = (
    failure: DeviceCommandFailure,
    context: { attempts: number; deviceId: string | null; phase?: DeviceCommandPhase },
  ): DeviceCommandProblem => {
    const conflict =
      (failure.code === "command_rejected" && isRevisionConflictText(failure.detail)) ||
      (failure.code === "request_failed" && isRevisionConflictText(errorText(failure.cause)));

    return {
      attempts: context.attempts,
      deviceId: context.deviceId,
      failure,
      phase: context.phase ?? "command",
      status: conflict ? "conflict" : "failed",
    };
  };

  const problemFromSignal = (
    signal: Exclude<SignalResult, { ok: true }>,
    context: { attempts: number; deviceId: string; phase?: DeviceCommandPhase },
  ): DeviceCommandProblem => {
    if (signal.reason === "timeout") {
      return { attempts: context.attempts, deviceId: context.deviceId, phase: context.phase ?? "command", status: "unconfirmed" };
    }

    if (signal.reason === "rejected") {
      return problemFromFailure({ code: "command_rejected", detail: signal.detail, seenBy: signal.seenBy }, context);
    }

    return problemFromFailure({ cause: signal.cause, code: "request_failed" }, context);
  };

  const readCommandRejection = async (commandId?: string | null) => {
    if (!commandId) {
      return null;
    }

    try {
      const command = await ports.commands.fetchStatus(commandId);
      if (command.status === "failed" || command.status === "cancelled") {
        return { detail: command.last_error ?? null };
      }
    } catch {
      // Command row visibility is not the runtime source of truth. Ignore lookup misses here.
    }

    return null;
  };

  // Signal 1: the cloud snapshot of the device shows what the command asked for.
  const waitForSnapshot = async (deviceId: string, wait: SnapshotWait): Promise<SignalResult> => {
    try {
      return await pollSnapshot(deviceId, wait);
    } catch (cause) {
      return { cause, ok: false, reason: "error" };
    }
  };

  const pollSnapshot = async (deviceId: string, wait: SnapshotWait): Promise<SignalResult> => {
    const startedAt = clock.now();
    let lastRefreshAt = startedAt - LIVE_WAIT_REFRESH_MS + LIVE_WAIT_FIRST_REFRESH_MS;
    const satisfied = (device: AddOneDevice | null): device is AddOneDevice =>
      !!device && (!wait.requireRevisionAdvance || device.runtimeRevision > wait.baseRevision) && wait.matches(device);

    while (clock.now() - startedAt < wait.timeoutMs) {
      const cached = ports.devices.peek(deviceId);
      if (satisfied(cached)) {
        return { device: cached, ok: true };
      }

      if (clock.now() - lastRefreshAt >= LIVE_WAIT_REFRESH_MS) {
        void invalidateQuietly();
        lastRefreshAt = clock.now();
      }

      await clock.sleep(LIVE_WAIT_CACHE_POLL_MS);
    }

    let latest: AddOneDevice | null;
    try {
      latest = await ports.devices.fetch(deviceId);
    } catch (cause) {
      return { cause, ok: false, reason: "error" };
    }
    if (satisfied(latest)) {
      return { device: latest, ok: true };
    }

    if (wait.readCommandFailureOnTimeout !== false) {
      const rejection = await readCommandRejection(wait.commandId);
      if (rejection) {
        if (isRevisionConflictText(rejection.detail)) {
          overlay.markConflictRecovery(deviceId, wait.baseRevision);
        }
        return { detail: rejection.detail, ok: false, reason: "rejected", seenBy: "snapshot" };
      }
    }

    if (wait.markConnectivityIssueOnTimeout !== false) {
      overlay.markConnectivityIssue(deviceId, wait.connectivityIssuePhase);
    }
    return { ok: false, reason: "timeout" };
  };

  // Signal 2: the command row itself reports that the board applied it.
  const waitForCommand = async (commandId: string, timeoutMs: number, pollMs = COMMAND_STATUS_POLL_MS): Promise<SignalResult> => {
    try {
      return await pollCommand(commandId, timeoutMs, pollMs);
    } catch (cause) {
      return { cause, ok: false, reason: "error" };
    }
  };

  const pollCommand = async (commandId: string, timeoutMs: number, pollMs: number): Promise<SignalResult> => {
    const startedAt = clock.now();

    while (clock.now() - startedAt < timeoutMs) {
      let command: { last_error?: string | null; status: string };
      try {
        command = await ports.commands.fetchStatus(commandId);
      } catch (cause) {
        return { cause, ok: false, reason: "error" };
      }

      if (command.status === "applied") {
        return { device: null, ok: true };
      }

      if (command.status === "failed" || command.status === "cancelled") {
        return { detail: command.last_error ?? null, ok: false, reason: "rejected", seenBy: "command" };
      }

      await clock.sleep(pollMs);
    }

    return { ok: false, reason: "timeout" };
  };

  const resolveTarget = async (
    deviceId: string | null | undefined,
    options: { fresh: boolean; requireLive: boolean | ((device: AddOneDevice) => boolean) },
  ): Promise<{ device: AddOneDevice; ok: true } | { failure: DeviceCommandFailure; ok: false }> => {
    let device: AddOneDevice | null;
    try {
      device = await ports.devices.resolve(deviceId, { fresh: options.fresh });
    } catch (cause) {
      return { failure: { cause, code: "request_failed" }, ok: false };
    }

    if (!device) {
      return { failure: { code: "no_device" }, ok: false };
    }

    const requireLive = typeof options.requireLive === "function" ? options.requireLive(device) : options.requireLive;
    if (requireLive && !device.isLive) {
      return { failure: { code: "device_offline" }, ok: false };
    }

    return { device, ok: true };
  };

  const refreshSnapshot = async (request: SnapshotRefreshRequest = {}): Promise<DeviceCommandOutcome<null>> => {
    const target = await resolveTarget(request.deviceId, { fresh: true, requireLive: false });
    if (!target.ok) {
      return problemFromFailure(target.failure, { attempts: 1, deviceId: request.deviceId ?? null, phase: "snapshot_refresh" });
    }

    const deviceId = target.device.id;
    const context = { attempts: 1, deviceId, phase: "snapshot_refresh" as const };
    const previousSnapshotAt = target.device.lastSnapshotAt ?? "";
    const previousRevision = target.device.runtimeRevision;

    let commandId: string | null;
    try {
      commandId = (await ports.commands.requestSnapshot(deviceId)).commandId ?? null;
    } catch (cause) {
      return problemFromFailure({ cause, code: "request_failed" }, context);
    }

    const landed = await waitForSnapshot(deviceId, {
      baseRevision: previousRevision,
      commandId,
      connectivityIssuePhase: request.connectivityIssuePhase,
      matches: (device) => (device.lastSnapshotAt ?? "") !== previousSnapshotAt || device.runtimeRevision > previousRevision,
      requireRevisionAdvance: false,
      timeoutMs: request.timeoutMs ?? DEVICE_COMMAND_WAIT_TIMEOUT_MS,
    });
    if (!landed.ok) {
      return problemFromSignal(landed, context);
    }

    overlay.clearConnectivityIssue(deviceId);
    return {
      attempts: 1,
      confirmedBy: "snapshot",
      device: landed.device,
      deviceId,
      fallbackFrom: null,
      receipt: null,
      status: "confirmed",
    };
  };

  const run = async <TReceipt>(request: DeviceCommandRequest<TReceipt>): Promise<DeviceCommandOutcome<TReceipt>> => {
    const recent = request.target.fresh === "unless_recent" ? ports.devices.recent?.(request.target.deviceId) : null;
    // A recent answer is only given for a live board, so `requireLive` holds.
    const target = recent
      ? { device: recent, ok: true as const }
      : await resolveTarget(request.target.deviceId, {
          fresh: request.target.fresh !== false,
          requireLive: request.target.requireLive,
        });
    if (!target.ok) {
      return problemFromFailure(target.failure, { attempts: 0, deviceId: request.target.deviceId ?? null });
    }

    const deviceId = target.device.id;
    let plan: DeviceCommandPlan<TReceipt>;
    try {
      plan = request.plan(target.device);
    } catch (cause) {
      return problemFromFailure({ cause, code: "request_failed" }, { attempts: 0, deviceId });
    }

    const mirror = plan.mirror;
    let mirrorState = mirror?.state ?? null;
    let sentOnRevision = 0;
    const timeoutMs = plan.confirm.timeoutMs ?? DEVICE_COMMAND_WAIT_TIMEOUT_MS;
    let attempts = 0;

    const attempt = async (baseRevision: number, refreshed?: AddOneDevice): Promise<DeviceCommandOutcome<TReceipt>> => {
      attempts += 1;
      const context = { attempts, deviceId };
      let sent: DeviceCommandSent<TReceipt>;
      try {
        sent = await plan.send({ baseRevision, deviceId, ...(refreshed ? { refreshed } : {}) });
      } catch (cause) {
        return problemFromFailure({ cause, code: "request_failed" }, context);
      }
      sentOnRevision = baseRevision;
      if (sent.mirrorState !== undefined) mirrorState = sent.mirrorState;

      const confirmed = (
        confirmedBy: "snapshot" | "command" | "not_required",
        device: AddOneDevice | null,
        fallbackFrom: "snapshot" | "command" | null = null,
      ): DeviceCommandOutcome<TReceipt> => ({
        attempts: context.attempts,
        confirmedBy,
        device,
        deviceId,
        fallbackFrom,
        receipt: sent.receipt,
        status: "confirmed",
      });

      if (plan.confirm.required && !plan.confirm.required(sent)) {
        return confirmed("not_required", null);
      }

      const commandId = sent.commandId ?? null;
      const snapshotWait = waitForSnapshot(deviceId, {
        baseRevision,
        commandId,
        connectivityIssuePhase: plan.confirm.connectivityIssuePhase,
        matches: (device) => plan.confirm.matches(device, sent),
        requireRevisionAdvance: plan.confirm.requireRevisionAdvance !== false,
        timeoutMs,
      });
      const commandWait =
        plan.confirm.signals === "snapshot_or_command" && commandId ? waitForCommand(commandId, timeoutMs) : null;

      if (!commandWait) {
        const snapshot = await snapshotWait;
        return snapshot.ok ? confirmed("snapshot", snapshot.device) : problemFromSignal(snapshot, context);
      }

      const first = await Promise.race([
        snapshotWait.then((result) => ({ kind: "snapshot" as const, result })),
        commandWait.then((result) => ({ kind: "command" as const, result })),
      ]);

      if (first.result.ok) {
        if (first.kind === "command") {
          // The board applied it; if the snapshot never shows up, ask the board to publish one.
          inBackground("Command applied before the runtime snapshot caught up", async () => {
            const snapshot = await snapshotWait;
            if (snapshot.ok) {
              return;
            }

            const refreshed = await refreshSnapshot({ deviceId, timeoutMs: DEVICE_COMMAND_WAIT_TIMEOUT_MS });
            if (refreshed.status !== "confirmed") {
              warn("Command applied before the runtime snapshot caught up", refreshed);
            }
          });
        }
        return confirmed(first.kind, first.result.device);
      }

      const other = first.kind === "snapshot" ? await commandWait : await snapshotWait;
      if (other.ok) {
        return confirmed(first.kind === "snapshot" ? "command" : "snapshot", other.device, first.kind);
      }

      return problemFromSignal(first.result, context);
    };

    const execute = async (): Promise<DeviceCommandOutcome<TReceipt>> => {
      if (mirror) {
        overlay.clearPendingMirror(deviceId);
        if (mirror.state && mirror.showFrom !== "command_confirmed") {
          overlay.setPendingMirror(deviceId, mirror.state);
        }
      }

      const firstRevision = plan.baseRevision ?? target.device.runtimeRevision;
      let outcome = await attempt(firstRevision);

      if (outcome.status === "conflict" && plan.retryOnConflict) {
        const refreshed = await resolveTarget(deviceId, { fresh: true, requireLive: true });
        if (!refreshed.ok) {
          outcome = problemFromFailure(refreshed.failure, { attempts, deviceId });
        } else if (refreshed.device.runtimeRevision !== firstRevision) {
          outcome = await attempt(refreshed.device.runtimeRevision, refreshed.device);
        }
      }

      if (outcome.status !== "confirmed") {
        if (mirror) {
          overlay.clearPendingMirror(deviceId);
        }
        return outcome;
      }

      let settle: { settle(device: AddOneDevice): boolean; timeoutMs: number } | null = null;
      if (mirror) {
        const release = mirror.release ?? "on_confirm";
        if (outcome.confirmedBy === "command" && outcome.fallbackFrom === null) {
          // Board applied, snapshot pending: keep (or now show) the mirror until the read model catches up.
          if (mirrorState && mirror.showFrom === "command_confirmed") {
            overlay.setPendingMirror(deviceId, { ...mirrorState, madeOnRevision: sentOnRevision });
          }
        } else if (outcome.confirmedBy !== "snapshot" || outcome.fallbackFrom !== null || release === "on_confirm") {
          overlay.clearPendingMirror(deviceId);
        } else if (release !== "by_read_model" && mirror.state) {
          settle = release;
        }
      }

      overlay.clearConnectivityIssue(deviceId);
      overlay.clearConflictRecovery(deviceId);
      void invalidateQuietly();

      if (settle) {
        const settleWait = settle;
        inBackground(
          "Pending mirror settle did not finish cleanly",
          async () => {
            await waitForSnapshot(deviceId, {
              baseRevision: firstRevision,
              markConnectivityIssueOnTimeout: false,
              matches: settleWait.settle,
              readCommandFailureOnTimeout: false,
              requireRevisionAdvance: false,
              timeoutMs: settleWait.timeoutMs,
            });
          },
          () => {
            overlay.clearPendingMirror(deviceId);
            void invalidateQuietly();
          },
        );
      }

      return outcome;
    };

    try {
      return await execute();
    } catch (cause) {
      // An adapter threw. Never leave a pending mirror behind.
      if (mirror) {
        try {
          overlay.clearPendingMirror(deviceId);
        } catch (error) {
          warn("Pending mirror could not be cleared", error);
        }
      }
      return problemFromFailure({ cause, code: "request_failed" }, { attempts, deviceId });
    }
  };

  type TappedDay = Pick<AddOneDevice, "historyEraStartedAt"> & { localDate: string | null };

  const tappedDay = (device: AddOneDevice): TappedDay => ({
    historyEraStartedAt: device.historyEraStartedAt,
    localDate: todayLocalDate(device),
  });

  // Never guess what a tap means on another day or habit: ask for a new one.
  const movedOn = (seen: TappedDay, device: AddOneDevice): DeviceCommandFailure | null => {
    if (!isSameHabit(seen, device)) {
      return { code: "habit_changed" };
    }
    return todayLocalDate(device) === seen.localDate ? null : { code: "board_date_changed" };
  };

  type ToggleLane = {
    allowConflictRetry: boolean;
    /** What the user meant when they tapped; null only when no device was on screen to read it from. */
    desiredState: boolean | null;
    key: string;
    /** The day and habit on screen at the tap. The intent is about these alone, also on a retry; null as above. */
    seen: TappedDay | null;
    sends: { count: number };
    ticket: number;
  };

  const toggleAttempt = async (request: TodayToggleRequest, lane: ToggleLane): Promise<TodayToggleOutcome> => {
    const displayed = ports.devices.displayed(request.deviceId);
    if (!displayed) {
      return problemFromFailure({ code: "no_device" }, { attempts: lane.sends.count, deviceId: request.deviceId ?? null });
    }

    const sessionDeviceId = displayed.id;
    const localDate = todayLocalDate(displayed);
    if (!localDate) {
      return problemFromFailure({ code: "board_date_missing" }, { attempts: lane.sends.count, deviceId: sessionDeviceId });
    }

    // The screen can have moved on since the tap: while it waited in the lane, or before a retry.
    const seen = lane.seen ?? tappedDay(displayed);
    const movedOnScreen = movedOn(seen, displayed);
    if (movedOnScreen) {
      return problemFromFailure(movedOnScreen, { attempts: lane.sends.count, deviceId: sessionDeviceId });
    }

    const desiredState = lane.desiredState ?? !displayed.days[displayed.today.weekIndex][displayed.today.dayIndex];
    const traceId = ports.newId();
    const startedAt = clock.now();
    const trace = (stage: string) => ports.trace?.(traceId, startedAt, stage);

    // The session belongs to whichever toggle the lane currently runs. Leftover background work,
    // or a toggle the lane abandoned, must not touch a newer toggle's session.
    const owns = () => lanes.isCurrent(lane.key, lane.ticket);
    const session = createTodayToggleSession(displayed, { desiredState, localDate, startedAt });
    if (owns()) {
      overlay.setToggleSession(sessionDeviceId, session);
    }
    trace("tap");
    trace("optimistic UI rendered");

    let sessionReleased = false;
    const releaseSession = () => {
      if (sessionReleased) {
        return;
      }
      sessionReleased = true;
      if (owns()) {
        overlay.clearToggleSession(sessionDeviceId);
      }
    };

    let target: AddOneDevice | null = null;
    const problemContext = () => ({ attempts: lane.sends.count, deviceId: target?.id ?? sessionDeviceId });

    const revert = (problem: DeviceCommandProblem): DeviceCommandProblem => {
      trace(`failed: ${problem.status}`);
      if (owns()) {
        overlay.setToggleSession(sessionDeviceId, { ...session, phase: "reverting" });
      }
      inBackground("Device list refresh failed", invalidateQuietly, releaseSession);
      if (problem.status === "conflict") {
        overlay.markConflictRecovery(target?.id ?? sessionDeviceId, target?.runtimeRevision);
      }
      return problem;
    };

    const giveUp = async (problem: DeviceCommandProblem): Promise<TodayToggleOutcome> => {
      if (!lane.allowConflictRetry || problem.status !== "conflict") {
        return revert(problem);
      }

      // The board is ahead of the cloud. Catch up, then send the same intent once more.
      trace("failed: conflict, retrying");
      // The day stays as it was tapped until the retry puts up its own: it would go back and forth on screen.
      let isCleared = false;
      const clearSession = () => {
        if (!isCleared && owns()) {
          overlay.clearToggleSession(sessionDeviceId);
        }
        isCleared = true;
      };
      // Not for ever: a request can stay without any answer.
      inBackground("Toggle session could not be cleared", () => clock.sleep(DEVICE_COMMAND_WAIT_TIMEOUT_MS), clearSession);
      const refreshed = await refreshSnapshot({ deviceId: target?.id ?? sessionDeviceId });
      if (refreshed.status !== "confirmed") {
        await invalidateQuietly();
      }
      clearSession();
      return toggleAttempt(request, { ...lane, allowConflictRetry: false, desiredState, seen });
    };

    const failWith = (failure: DeviceCommandFailure) => giveUp(problemFromFailure(failure, problemContext()));

    const attempt = async (): Promise<TodayToggleOutcome> => {
      // The retry after a conflict always asks: what was known here has just been refused.
      const recent = lane.allowConflictRetry ? ports.devices.recent?.(request.deviceId) : null;
      if (recent) {
        target = recent;
      } else {
        const resolved = await resolveTarget(request.deviceId, { fresh: true, requireLive: true });
        if (!resolved.ok) {
          return failWith(resolved.failure);
        }
        target = resolved.device;
      }

      if (target.needsSnapshotRefresh) {
        const refreshed = await refreshSnapshot({ deviceId: target.id });
        if (refreshed.status !== "confirmed") {
          return giveUp({ ...refreshed, attempts: lane.sends.count });
        }

        const reresolved = await resolveTarget(target.id, { fresh: true, requireLive: true });
        if (!reresolved.ok) {
          return failWith(reresolved.failure);
        }
        target = reresolved.device;
      }

      if (!todayLocalDate(target)) {
        return failWith({ code: "board_date_missing" });
      }

      // The board rolled over to another day, or got a new habit, between the tap and now.
      const movedOnBoard = movedOn(seen, target);
      if (movedOnBoard) {
        return failWith(movedOnBoard);
      }

      if (!owns()) {
        // The lane gave up on this toggle and moved on. Do not send a stale intent.
        return problemFromFailure({ code: "superseded" }, problemContext());
      }

      const deviceId = target.id;
      const baseRevision = target.runtimeRevision;
      const baseSnapshotAt = target.lastSnapshotAt ?? "";

      let commandId: string | null;
      lane.sends.count += 1;
      const context = { attempts: lane.sends.count, deviceId };
      try {
        const sent = await request.send({ baseRevision, clientEventId: traceId, desiredState, deviceId, localDate });
        commandId = sent.commandId ?? null;
      } catch (cause) {
        return failWith({ cause, code: "request_failed" });
      }
      trace("command queued");

      const commandWait = commandId
        ? waitForCommand(commandId, DAY_TOGGLE_BACKGROUND_CONFIRM_TIMEOUT_MS, DAY_TOGGLE_STATUS_POLL_MS).then((result) => {
            if (result.ok) {
              trace("command applied");
            }
            return result;
          })
        : null;

      const isFreshSnapshot = (device: AddOneDevice) =>
        (device.lastSnapshotAt ?? "") !== baseSnapshotAt || device.runtimeRevision > baseRevision;
      const showsDesiredDay = (device: AddOneDevice) =>
        isFreshSnapshot(device) && getDayStateByLocalDate(device, localDate) === desiredState;
      const waitForDayState = (timeoutMs: number) =>
        waitForSnapshot(deviceId, {
          baseRevision,
          commandId,
          matches: showsDesiredDay,
          requireRevisionAdvance: false,
          timeoutMs,
        });

      const announceConfirmed = () => {
        if (owns()) {
          overlay.markToggleSessionConfirmed(sessionDeviceId, clock.now());
        }
        try {
          request.onConfirmed?.({ desiredState, deviceId, localDate });
        } catch (error) {
          warn("Toggle confirmation listener failed", error);
        }
        overlay.clearConnectivityIssue(deviceId);
        overlay.clearConflictRecovery(deviceId);
        void invalidateQuietly();
      };

      // The day is confirmed; keep the optimistic totals on screen until the board's own totals match.
      const settleTotals = async () => {
        const settled = await waitForSnapshot(deviceId, {
          baseRevision,
          markConnectivityIssueOnTimeout: false,
          matches: (device) =>
            showsDesiredDay(device) &&
            device.recordedDaysTotal === session.optimisticSnapshot.recordedDaysTotal &&
            device.successfulWeeksTotal === session.optimisticSnapshot.successfulWeeksTotal,
          readCommandFailureOnTimeout: false,
          requireRevisionAdvance: false,
          timeoutMs: DAY_TOGGLE_CONFIRM_TIMEOUT_MS,
        });

        if (settled.ok) {
          trace("kpi settlement complete");
          releaseSession();
          overlay.clearConnectivityIssue(deviceId);
          overlay.clearConflictRecovery(deviceId);
          void invalidateQuietly();
          return;
        }

        trace("kpi settlement fallback");
        warn("Falling back to the authoritative KPI totals after delayed settlement", settled);
        await invalidateQuietly();
      };

      const confirmed = (confirmedBy: "snapshot" | "command"): TodayToggleOutcome => ({
        attempts: lane.sends.count,
        confirmedBy,
        desiredState,
        deviceId,
        localDate,
        status: "confirmed",
      });

      let confirmation = await waitForDayState(DAY_TOGGLE_CONFIRM_TIMEOUT_MS);
      if (!confirmation.ok) {
        if (confirmation.reason !== "timeout") {
          return giveUp(problemFromSignal(confirmation, context));
        }

        trace("confirmation slow");
        if (commandWait) {
          const commandSettled = await Promise.race([
            commandWait,
            clock.sleep(DAY_TOGGLE_COMMAND_APPLIED_GRACE_MS).then(() => null),
          ]);
          if (commandSettled && !commandSettled.ok) {
            return giveUp(problemFromSignal(commandSettled, context));
          }
        }

        const refreshed = await refreshSnapshot({ deviceId, timeoutMs: DAY_TOGGLE_REFRESH_FALLBACK_TIMEOUT_MS });
        if (refreshed.status !== "confirmed") {
          warn("Refresh fallback did not accelerate toggle confirmation", refreshed);
        }

        confirmation = await waitForDayState(DAY_TOGGLE_CONFIRM_TIMEOUT_MS);
        if (!confirmation.ok) {
          trace("confirmation still waiting after refresh fallback");
          if (owns()) {
            overlay.markToggleSessionAwaitingConfirmation(sessionDeviceId);
          }

          if (confirmation.reason === "timeout" && commandWait) {
            const commandSettled = await commandWait;
            if (commandSettled.ok) {
              trace("command applied before snapshot confirmation");
              inBackground(
                "Background confirmation did not fully settle after command apply",
                async () => {
                  const late = await waitForDayState(DAY_TOGGLE_BACKGROUND_CONFIRM_TIMEOUT_MS);
                  if (!late.ok) {
                    warn("Background confirmation did not fully settle after command apply", late);
                    await invalidateQuietly();
                    return;
                  }

                  trace("delayed authoritative day-state confirmed");
                  announceConfirmed();
                  await settleTotals();
                },
                releaseSession,
              );

              return confirmed("command");
            }
          }

          return giveUp(problemFromSignal(confirmation, context));
        }
      }

      trace("authoritative day-state confirmed");
      announceConfirmed();
      if (commandWait) {
        void commandWait.then((settled) => {
          if (!settled.ok) {
            warn("Day-state command row settled after the authoritative device state", settled);
          }
        });
      }
      inBackground("Toggle totals did not settle cleanly", settleTotals, releaseSession);

      return confirmed("snapshot");
    };

    try {
      return await attempt();
    } catch (cause) {
      // An adapter threw after the optimistic session went up. Revert it; never leave the
      // session (and with it the home button) stuck.
      const problem = problemFromFailure({ cause, code: "request_failed" }, problemContext());
      try {
        return revert(problem);
      } catch (error) {
        warn("Toggle session could not be reverted", error);
        try {
          releaseSession();
        } catch (releaseError) {
          warn("Toggle session could not be cleared", releaseError);
        }
        return problem;
      }
    }
  };

  // A tap means "the opposite of the newest intent still in the lane", or, when the lane is
  // idle, the opposite of what is on screen. The intents are kept on the shared lanes, so this
  // holds across runners; a tap issued through lanes that are not shared starts from the screen.
  const pendingIntent = lanes.pendingIntents;

  const toggleToday = (request: TodayToggleRequest): Promise<TodayToggleOutcome> => {
    let displayed: AddOneDevice | null = null;
    try {
      displayed = ports.devices.displayed(request.deviceId);
    } catch (error) {
      warn("Displayed device could not be read", error);
    }

    const key = displayed?.id ?? request.deviceId ?? "";
    const shownState = displayed ? displayed.days[displayed.today.weekIndex]?.[displayed.today.dayIndex] : undefined;
    const baseState = pendingIntent.get(key)?.desiredState ?? shownState;
    const intent = baseState === undefined ? null : { desiredState: !baseState };
    if (intent) {
      pendingIntent.set(key, intent);
    }

    return lanes.run(
      key,
      async (ticket) => {
        try {
          return await toggleAttempt(request, {
            allowConflictRetry: true,
            desiredState: intent?.desiredState ?? null,
            key,
            seen: displayed ? tappedDay(displayed) : null,
            sends: { count: 0 },
            ticket,
          });
        } catch (cause) {
          return problemFromFailure({ cause, code: "request_failed" }, { attempts: 0, deviceId: displayed?.id ?? null });
        }
      },
      {
        onRelease: () => {
          if (intent && pendingIntent.get(key) === intent) {
            pendingIntent.delete(key);
          }
        },
      },
    );
  };

  return { refreshSnapshot, run, toggleToday };
}
