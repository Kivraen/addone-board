// The setup cloud over a small backend interface (design 1.1 steps 6-10, 6).
// The page gives it a tiny fetch client (web/setup/src/supabase-lite.ts); the
// app could later give it supabase-js. No React, no Supabase SDK here.
//
// Calls, in the order the machine asks for them:
//   createSession  recovery only: devices?hardware_uid=eq.<uid> (owner-only RLS)
//                  rpc create_device_onboarding_session
//   ownsBoard      devices?hardware_uid=eq.<uid> (owner-only RLS), before an erase
//   bind           rpc bind_device_onboarding_session, through runSessionBindLoop
//                  (lib/device-session-binding.ts: retries, the auth refresh,
//                  an old backend without the RPC)
//   markWaiting    rpc mark_device_onboarding_waiting (after the board accepted)
//   watchSession   device_onboarding_sessions?id=eq.<id>, every 3 s (as the app)
//   findClaimed    device_onboarding_sessions?id=in.(...)&status=eq.claimed, before
//                  a new try, so a board that has joined is not set up twice
//   cancelSession  rpc cancel_device_onboarding_session (Start over)
//
// The habit step of a new board, after the claim (as the app's onboarding
// finishes, app/(app)/onboarding/index.tsx handleFinishSetup):
//   findUnfinishedSetup  device_onboarding_sessions?status=eq.claimed (own rows,
//                        RLS), read with the app's own rule
//                        (claimedSessionShouldHideDevice): the newest claimed
//                        session of each board decides; then devices?id=in.(...)
//                        (owner-only RLS: approved owners) so a board the person
//                        no longer owns is never offered
//   restoreDays    device_onboarding_sessions?id=eq.<id>, then devices?id=eq.<id>:
//                  recovery_state "recovering" (started over, same account, a
//                  backup exists) means rpc restore_current_board_to_device_from_app
//                  and complete_device_onboarding_session, with no habit step
//   keepDays       the same reads, then rpc keep_board_days_from_app: a board
//                  started over and used without an account keeps its own days
//   saveHabit      device_onboarding_sessions?id=eq.<id> for the board's id, then
//                  rpc update_active_habit_metadata_from_app with the name, the
//                  mode (p_weekly_target null = Simple, 1..7 = Goal; board
//                  recipes Contract v1), no daily minimum (the step no longer
//                  asks for one) and the time zone in the settings patch, then
//                  (best effort, as the app)
//                  rpc mark_first_habit_created_for_email_lifecycle
//   finalizeSession rpc complete_device_onboarding_session
// Both RPCs are safe to repeat: the first upserts and queues a board command
// only for what changed, the second keeps the first finalized_at. A refusal
// that trying again cannot change (not the owner, the session gone) is a
// SetupCloudError ("not_owner", "session_gone"). Simple refused for a board
// on old firmware (recipe_engine 0) is "simple_unsupported": Goal still works.
//
// Time zone: the browser's zone resolved as the app resolves the phone's
// (resolvePhoneTimezoneForDevice: a zone the firmware knows, otherwise its
// current fixed UTC offset, otherwise UTC). The same value goes into the new
// session (p_bootstrap_timezone) and into the habit save's settings patch:
// the board learns its zone only from an apply_device_settings command.
//
// The claim token is returned to the machine and never logged.

import { claimedSessionShouldHideDevice, normalizeDeviceOnboardingFlowKind } from "../device-onboarding-session";
import { runSessionBindLoop } from "../device-session-binding";
import { resolvePhoneTimezoneForDevice } from "../device-timezone";
import { SetupCloudError } from "./types";
import type { HabitToSave, SessionContext, SessionStatus, SetupCloud, SetupFlowKind, UnfinishedSetup } from "./types";

export interface CloudBackend {
  // False once the sign-in is gone (signed out, or a refresh was refused).
  isSignedIn(): boolean;
  // Renews the access token. Throws when it cannot.
  refreshAuth(): Promise<void>;
  // POST /rest/v1/rpc/<name>. Errors carry `code`, `message`, `status`.
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>;
  // GET /rest/v1/<table>?<query>, as rows.
  select(table: string, query: Record<string, string>): Promise<unknown[]>;
}

export interface SetupCloudOptions {
  backend: CloudBackend;
  clearInterval?: (handle: unknown) => void;
  // Event names only; never tokens.
  log?: (event: string, details?: Record<string, unknown>) => void;
  now?: () => number;
  pollMs?: number;
  setInterval?: (run: () => void, ms: number) => unknown;
  sleep?: (ms: number) => Promise<void>;
  // The browser's IANA zone for a new board (the app sends the phone's),
  // resolved here for the firmware.
  timezone?: () => string | null;
}

export const SESSION_POLL_MS = 3_000;
const DEFAULT_PROFILE = "addone-v1";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME_PATTERN = /^\d{2}:\d{2}(:\d{2})?$/;
const SETTLED: ReadonlySet<string> = new Set(["claimed", "failed", "expired", "cancelled"]);
// Claimed sessions read when looking for an unfinished setup, newest first.
const CLAIMED_SESSIONS_LIMIT = "50";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The app's reading (lib/supabase/device-row-mapping.ts mapOwnedDevices):
// the newest claimed session of each board decides; a board whose newest is a
// new-board session without finalized_at is hidden in the app. Every such
// board, newest first. Rows must be newest first.
export function unfinishedSetupsFromRows(rows: readonly unknown[]): UnfinishedSetup[] {
  const decided = new Set<string>();
  const found: UnfinishedSetup[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.device_id !== "string" || !UUID_PATTERN.test(row.device_id)) continue;
    if (decided.has(row.device_id)) continue;
    decided.add(row.device_id);
    if (typeof row.id !== "string" || !UUID_PATTERN.test(row.id)) continue;
    const finalizedAt = typeof row.finalized_at === "string" ? row.finalized_at : null;
    const flowKind = normalizeDeviceOnboardingFlowKind(typeof row.flow_kind === "string" ? row.flow_kind : null);
    if (claimedSessionShouldHideDevice({ finalizedAt, flowKind })) found.push({ deviceId: row.device_id, sessionId: row.id });
  }
  return found;
}

// The newest one, or (with `owned`: device id -> board ID, from the
// owner-only devices read) the newest whose board the person still owns.
// hardwareUid: only that board's.
export function unfinishedSetupFromRows(rows: readonly unknown[], owned?: ReadonlyMap<string, string | null>, hardwareUid?: string): UnfinishedSetup | null {
  for (const setup of unfinishedSetupsFromRows(rows)) {
    if (!owned) return setup;
    if (owned.has(setup.deviceId) && (!hardwareUid || owned.get(setup.deviceId) === hardwareUid)) return { ...setup, hardwareUid: owned.get(setup.deviceId) ?? null };
  }
  return null;
}

// The browser's zone as the board can use it (the app's rule for the phone's).
export function boardTimezone(raw: string | null | undefined, date = new Date()): string {
  return resolvePhoneTimezoneForDevice(raw ?? "", date).resolvedValue;
}

// Refusals the habit step cannot get past by trying again (the SQL's own
// words: 20260426072500, 20260407073000).
const NOT_OWNER = /only the owner can|device not found|missing its board/i;
const SESSION_GONE = /onboarding session not found|only claimed onboarding sessions/i;

// A Simple save the cloud refuses (a 4xx answer): the modes SQL's own words
// (20261216103000, board needs recipe_engine >= 1), or the pre-modes SQL's
// refusal of a null target: a backend from before modes cannot do Simple either.
const SIMPLE_REFUSED = /^This board needs a firmware update before it can use Simple\.$|^Weekly target must be between 1 and 7\.$/;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : isRecord(error) && typeof error.message === "string" ? error.message : "";
}

function classifyHabitRefusal(error: unknown): SetupCloudError | null {
  const message = errorMessage(error);
  if (NOT_OWNER.test(message)) return new SetupCloudError("not_owner", message);
  if (SESSION_GONE.test(message)) return new SetupCloudError("session_gone", message);
  return null;
}

function classifySimpleRefusal(error: unknown): SetupCloudError | null {
  const status = errorStatus(error);
  if (status !== null && (status < 400 || status >= 500)) return null;
  const message = errorMessage(error).trim();
  return SIMPLE_REFUSED.test(message) ? new SetupCloudError("simple_unsupported", message) : null;
}

function errorStatus(error: unknown): number | null {
  return isRecord(error) && typeof error.status === "number" ? error.status : null;
}

// The same reading as mapDeviceOnboardingSessionRow in the app's repository:
// an active session past expires_at counts as expired.
export function sessionStatusFromRow(row: unknown, nowMs: number): SessionStatus | null {
  if (!isRecord(row) || typeof row.status !== "string") return null;
  const lastError = typeof row.last_error === "string" ? row.last_error : null;
  const expiresAt = typeof row.expires_at === "string" ? Date.parse(row.expires_at) : NaN;
  const active = row.status !== "claimed" && row.status !== "cancelled";
  if (active && Number.isFinite(expiresAt) && expiresAt <= nowMs && row.status !== "failed") {
    return { lastError, status: "expired" };
  }
  return { lastError, status: row.status };
}

export function createSetupCloud(options: SetupCloudOptions): SetupCloud {
  const { backend } = options;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const setPoll = options.setInterval ?? ((run: () => void, ms: number) => setInterval(run, ms));
  const clearPoll = options.clearInterval ?? ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>));
  const log = options.log ?? (() => undefined);
  const pollMs = options.pollMs ?? SESSION_POLL_MS;
  const flows = new Map<string, SetupFlowKind>();
  const restored = new Set<string>();

  const requireSignIn = () => {
    if (!backend.isSignedIn()) throw new SetupCloudError("signed_out", "Sign in again.");
  };
  // A call that failed because the sign-in ended says so.
  async function guarded<T>(work: () => Promise<T>): Promise<T> {
    requireSignIn();
    try {
      return await work();
    } catch (error) {
      if (!backend.isSignedIn() || errorStatus(error) === 401) throw new SetupCloudError("signed_out", "Sign in again.");
      throw error;
    }
  }

  async function readSession(sessionId: string): Promise<SessionStatus | null> {
    const rows = await backend.select("device_onboarding_sessions", {
      id: `eq.${sessionId}`,
      select: "status,last_error,expires_at",
    });
    return sessionStatusFromRow(rows[0], now());
  }

  // finalized_at: a setup finished before is not this visit's to finish again.
  async function newestClaimed(sessionIds: string[]): Promise<string | null> {
    if (sessionIds.length === 0) return null;
    const rows = await backend.select("device_onboarding_sessions", {
      id: `in.(${sessionIds.join(",")})`,
      order: "claimed_at.desc.nullslast",
      select: "id,finalized_at",
      status: "eq.claimed",
    });
    const row = rows.find((candidate) => isRecord(candidate) && !candidate.finalized_at);
    return isRecord(row) && typeof row.id === "string" ? row.id : null;
  }

  return {
    async createSession(flow: SetupFlowKind, context: SessionContext = {}) {
      return guarded(async () => {
        let expectedDeviceId: string | null = null;
        let timezone: string | null = boardTimezone(options.timezone?.() ?? null, new Date(now()));
        let dayResetTime = "00:00:00";
        if (flow === "recovery") {
          // A recovery session names the board (create_device_onboarding_session
          // refuses one without it). Owner-only RLS: no row means the board is
          // not in this account.
          const rows = context.hardwareUid
            ? await backend.select("devices", {
                hardware_uid: `eq.${context.hardwareUid}`,
                limit: "1",
                select: "id,timezone,day_reset_time",
              })
            : [];
          const device = rows[0];
          if (!isRecord(device) || typeof device.id !== "string") {
            throw new SetupCloudError("not_in_account", "This board is not in this account.");
          }
          expectedDeviceId = device.id;
          // As the app's recovery screen: keep the board's own zone and reset time.
          if (typeof device.timezone === "string") timezone = device.timezone;
          if (typeof device.day_reset_time === "string" && TIME_PATTERN.test(device.day_reset_time)) {
            dayResetTime = device.day_reset_time.length === 5 ? `${device.day_reset_time}:00` : device.day_reset_time;
          }
        }
        const data = await backend.rpc("create_device_onboarding_session", {
          p_bootstrap_day_reset_time: dayResetTime,
          p_bootstrap_timezone: timezone,
          p_expected_device_id: expectedDeviceId,
          p_flow_kind: flow,
          p_hardware_profile_hint: context.hardwareProfile || DEFAULT_PROFILE,
        });
        const row = Array.isArray(data) ? data[0] : data;
        if (!isRecord(row) || typeof row.id !== "string" || !UUID_PATTERN.test(row.id) || typeof row.claim_token !== "string") {
          throw new Error("The setup session could not be created.");
        }
        flows.set(row.id, flow);
        log("session_created", { flow });
        return { claimToken: row.claim_token, sessionId: row.id };
      });
    },

    async bind(sessionId: string, hardwareUid: string) {
      requireSignIn();
      const outcome = await runSessionBindLoop(
        {
          bind: () => backend.rpc("bind_device_onboarding_session", { p_hardware_uid: hardwareUid, p_session_id: sessionId }),
          // A lapsed sign-in ends the loop at once: the user signs in again.
          isCancelled: () => !backend.isSignedIn(),
          isClaimInProgress: () => false,
          log,
          // Over USB the bind comes before anything is sent; the machine
          // marks the session waiting once the board accepted (design 1.1 step 9).
          markWaiting: async () => undefined,
          now,
          refreshAuth: () => backend.refreshAuth(),
          refreshSession: () => readSession(sessionId),
          sleep,
        },
        { flow: flows.get(sessionId) ?? "onboarding" },
      );
      switch (outcome.kind) {
        case "bound":
        case "unsupported": // old backend without the RPC: go on, as the app does
        case "ignored_in_recovery": // the board's own owner needs no binding
          return;
        case "cancelled":
          throw new SetupCloudError("signed_out", "Sign in again.");
        case "session_settled":
          throw new Error("The setup session ended.");
        case "failed":
          if (outcome.failure.kind === "auth") throw new SetupCloudError("signed_out", "Sign in again.");
          throw new Error(outcome.failure.kind);
      }
    },

    async markWaiting(sessionId: string) {
      await guarded(() => backend.rpc("mark_device_onboarding_waiting", { p_session_id: sessionId }));
    },

    async ownsBoard(hardwareUid: string) {
      return guarded(async () => (await backend.select("devices", { hardware_uid: `eq.${hardwareUid}`, limit: "1", select: "id" })).length > 0);
    },

    async findUnfinishedSetup(hardwareUid?: string) {
      return guarded(async () => {
        const rows = await backend.select("device_onboarding_sessions", {
          limit: CLAIMED_SESSIONS_LIMIT,
          // As the app: claimed_at newest first (nulls last), then created_at.
          order: "claimed_at.desc.nullslast,created_at.desc",
          select: "id,device_id,claimed_at,created_at,finalized_at,flow_kind",
          status: "eq.claimed",
        });
        const candidates = unfinishedSetupsFromRows(rows);
        if (candidates.length === 0) {
          log("unfinished_checked", { found: false });
          return null;
        }
        // Direct reads of devices are owner-only (approved owner, R1): a board
        // given away or removed since its setup does not come back.
        const devices = await backend.select("devices", {
          id: `in.(${candidates.map((candidate) => candidate.deviceId).join(",")})`,
          select: "id,hardware_uid",
        });
        const owned = new Map<string, string | null>();
        for (const device of devices) {
          if (isRecord(device) && typeof device.id === "string") owned.set(device.id, typeof device.hardware_uid === "string" ? device.hardware_uid : null);
        }
        const found = unfinishedSetupFromRows(rows, owned, hardwareUid);
        log("unfinished_checked", { found: found !== null });
        return found;
      });
    },

    async restoreDays(sessionId: string, { ask = false }: { ask?: boolean } = {}) {
      return guarded(async () => {
        const session = (await backend.select("device_onboarding_sessions", { id: `eq.${sessionId}`, select: "device_id,status" }))[0];
        if (!isRecord(session) || session.status !== "claimed" || typeof session.device_id !== "string") return false;
        if (!restored.has(sessionId)) {
          const device = (await backend.select("devices", { id: `in.(${session.device_id})`, select: "id,recovery_state" }))[0];
          if (!isRecord(device) || device.recovery_state !== "recovering") return false;
          if (ask) return "ask" as const;
          try {
            await backend.rpc("restore_current_board_to_device_from_app", { p_device_id: session.device_id, p_request_id: crypto.randomUUID() });
          } catch {
            // The board stays "recovering": the app puts the days back.
            log("restore_left_to_app");
          }
          restored.add(sessionId);
        }
        await backend.rpc("complete_device_onboarding_session", { p_session_id: sessionId });
        log("days_restored");
        return true;
      });
    },

    async keepDays(sessionId: string) {
      return guarded(async () => {
        const session = (await backend.select("device_onboarding_sessions", { id: `eq.${sessionId}`, select: "device_id,status" }))[0];
        if (!isRecord(session) || session.status !== "claimed" || typeof session.device_id !== "string") {
          throw new SetupCloudError("session_gone", "The setup session is not claimed.");
        }
        // A retry after a lost answer finds the board no longer waiting.
        const device = (await backend.select("devices", { id: `in.(${session.device_id})`, select: "id,recovery_state" }))[0];
        if (isRecord(device) && device.recovery_state === "recovering") await backend.rpc("keep_board_days_from_app", { p_device_id: session.device_id });
        log("board_days_kept");
      });
    },

    async saveHabit(sessionId: string, habit: HabitToSave) {
      return guarded(async () => {
        const rows = await backend.select("device_onboarding_sessions", {
          id: `eq.${sessionId}`,
          select: "device_id,status,flow_kind,finalized_at",
        });
        const row = rows[0];
        if (!isRecord(row) || row.status !== "claimed" || row.finalized_at || typeof row.device_id !== "string" || !UUID_PATTERN.test(row.device_id)) {
          throw new SetupCloudError("session_gone", "The setup session is not claimed.");
        }
        const deviceId = row.device_id;
        let saved: unknown;
        try {
          saved = await backend.rpc("update_active_habit_metadata_from_app", {
            // The step asks only for a name and a mode; the app shows its own
            // placeholder for a missing daily minimum.
            p_daily_minimum: null,
            p_device_id: deviceId,
            p_habit_name: habit.name,
            // The time zone always goes with it: the board learns its zone
            // only from this command, and its first snapshot may already have
            // put its default zone in the row (the app sends it when the row
            // differs, which misses that race). The palette is left as it is
            // (the default on a new board).
            // recipe_id chooses the mode ("Cloud: as built"): 1..7 alone keeps
            // the board's current mode, so Goal needs it said. The cloud never
            // forwards recipe_id to the board.
            p_settings_patch: {
              recipe_id: habit.weeklyTarget === null ? "simple" : "weekly_goal",
              timezone: boardTimezone(options.timezone?.() ?? null, new Date(now())),
            },
            // null: Simple (allowed only when the board's firmware can do it).
            p_weekly_target: habit.weeklyTarget,
          });
        } catch (error) {
          throw classifyHabitRefusal(error) ?? (habit.weeklyTarget === null ? classifySimpleRefusal(error) : null) ?? error;
        }
        log("habit_saved", { mode: habit.weeklyTarget === null ? "simple" : "goal" });
        // As the app (hooks/use-devices.ts): best effort, never in the way.
        const receipt = isRecord(saved) ? saved : {};
        try {
          await backend.rpc("mark_first_habit_created_for_email_lifecycle", {
            p_device_id: typeof receipt.device_id === "string" ? receipt.device_id : deviceId,
            p_habit_started_on_local: typeof receipt.habit_started_on_local === "string" ? receipt.habit_started_on_local : null,
            p_history_era: typeof receipt.history_era === "number" ? receipt.history_era : null,
          });
        } catch {
          log("first_habit_email_not_recorded");
        }
        // The mode as the cloud now holds it (recipe_id; weekly_target is the
        // remembered goal, so only Goal shows it).
        const recipeId = receipt.recipe_id === "simple" || receipt.recipe_id === "weekly_goal" ? receipt.recipe_id : null;
        const target = typeof receipt.weekly_target === "number" && Number.isInteger(receipt.weekly_target) && receipt.weekly_target >= 1 && receipt.weekly_target <= 7 ? receipt.weekly_target : null;
        if (recipeId === "simple") return { deviceId, saved: { weeklyTarget: null } };
        if (recipeId === "weekly_goal" && target !== null) return { deviceId, saved: { weeklyTarget: target } };
        return { deviceId };
      });
    },

    async finalizeSession(sessionId: string) {
      await guarded(async () => {
        try {
          await backend.rpc("complete_device_onboarding_session", { p_session_id: sessionId });
        } catch (error) {
          throw classifyHabitRefusal(error) ?? error;
        }
      });
      log("session_finalized");
    },

    async cancelSession(sessionId: string) {
      if (!backend.isSignedIn()) return;
      await backend.rpc("cancel_device_onboarding_session", { p_reason: "Cancelled on the setup page.", p_session_id: sessionId });
    },

    async findClaimed(sessionIds: string[]) {
      return guarded(() => newestClaimed(sessionIds));
    },

    watchSession(sessionId: string, cb: (status: SessionStatus, sessionId?: string) => void, earlier: string[] = []) {
      let stopped = false;
      let busy = false;
      let last = "";
      const tick = async () => {
        if (stopped || busy || !backend.isSignedIn()) return;
        busy = true;
        try {
          const status = await readSession(sessionId);
          const key = status ? `${status.status}\u0000${status.lastError ?? ""}` : "";
          if (!stopped && status && key !== last) {
            last = key;
            cb(status);
          }
          if (!stopped && earlier.length > 0 && status?.status !== "claimed") {
            const claimed = await newestClaimed(earlier);
            if (!stopped && claimed) {
              cb({ lastError: null, status: "claimed" }, claimed);
              return stop();
            }
          }
          // A settled session does not change again: stop asking.
          if (status && SETTLED.has(status.status)) stop();
        } catch {
          // The next tick tries again; the board's own events still decide.
        } finally {
          busy = false;
        }
      };
      let handle: unknown = null;
      const stop = () => {
        stopped = true;
        if (handle !== null) clearPoll(handle);
        handle = null;
      };
      handle = setPoll(() => void tick(), pollMs);
      void tick();
      return stop;
    },
  };
}
