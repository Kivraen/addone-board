// A practice cloud for `?fake=board`: a fake `fetch` that answers the few
// Supabase Auth and PostgREST calls the page makes, so practice mode runs the
// real client (supabase-lite.ts) and the real cloud adapter (lib/setup/cloud.ts).
// The practice board (fake-board.ts) redeems its claim here. Nothing leaves
// the page; dev-only and loaded only on localhost, like the practice board.
//
// Sign-in accepts one fixed code, shown on the page in practice mode only.

import { addLocalDays, daysBetween, weekStartOf } from "../../../lib/board-layout";
import { recipeForMode } from "../../../lib/board-recipe";
import { getLogicalToday } from "../../../lib/runtime-board-projection";
import { assertPracticeHost } from "./page-rules";

export const PRACTICE_CODE = "246810";
export const PRACTICE_URL = "https://practice.invalid";
export const PRACTICE_ANON_KEY = "practice-anon-key";

// Scenarios this cloud acts on (the names are shared with fake-board.ts).
//   wrong_code       the first code is refused, whatever was typed
//   expired_sign_in  the sign-in lapses (and cannot be renewed) right after
//                    the setup session is created
//   claim_refused    the claim is refused: too many new boards
//   registration_closed  the claim is refused: new boards are switched off
//   owned_elsewhere  the board is still owned by another account
//   other_account    a set-up board that is not in this account
//   name_save_fails  the first update_active_habit_metadata_from_app fails
//   finalize_fails   the first complete_device_onboarding_session fails
//   unfinished       the board is in this account, claimed by an earlier
//                    setup whose habit was never named (not finalized)
//   another_unfinished  an earlier unfinished setup of another board of this
//                    account; it must not interrupt this one
//   no_longer_owned  an earlier unfinished setup of a board given away since
//                    (never offered), and this board leaves the account
//                    before its habit is saved (the save is refused as the
//                    SQL refuses it: not the owner)
//   save_sign_in_expires  the sign-in lapses (and cannot be renewed) at the
//                    first habit save
//   no_simple        the board's firmware has no modes (recipe_engine 0, as
//                    the board reports at its claim): Simple is refused, Goal works
// Boards that are already set up (update, same) are in this account.
//
// Modes (board recipes, Contract v1): the board reports its mode and recipe
// engine when it claims (as its first snapshot would); the habit save takes
// p_weekly_target null for Simple, refused when the engine is 0, and 1..7 for
// Goal, and queues a "recipe" command when the mode changes.

export type RecipeId = "simple" | "weekly_goal";

// What the board says about its mode (snapshot settings.recipe, recipe_caps).
export interface BoardRecipe {
  engine: number;
  id: RecipeId;
}

export type ClaimResult =
  | { kind: "claimed" }
  | { kind: "retry"; reason: string }
  | { kind: "failed"; message: string; reason: string };

const PRACTICE_USER_ID = "ac000000-0000-4000-8000-000000000001";

export interface PracticeCloud {
  fetch(url: string, init: RequestInit): Promise<Response>;
  // The board's claim (redeem_device_onboarding_claim, much simplified).
  redeem(claim: { claimToken: string; hardwareUid: string; recipe?: BoardRecipe; sessionId: string }): ClaimResult;
  readonly world: {
    cancelled: number;
    codesSent: number;
    devices: PracticeDevice[];
    // mark_first_habit_created_for_email_lifecycle calls, as sent.
    emailLifecycle: Record<string, unknown>[];
    // What update_active_habit_metadata_from_app saved, per device id.
    habits: Record<string, PracticeHabit>;
    // Board commands queued by the habit save (kinds and payload keys only).
    commands: { deviceId: string; keys: string[] }[];
    // This account's own profiles row.
    profile: { display_name: string; first_name: string | null; last_name: string | null; username: string | null };
    // The answer to "Show your board to everyone?"; null: not asked yet.
    boardsShown: boolean | null;
    sessions: PracticeSession[];
  };
}

// devices: recipe_id and recipe_engine mirror what the board reported;
// weekly_target stays 1..7 (the remembered goal).
interface PracticeDevice {
  hardwareUid: string;
  id: string;
  recipeEngine: number;
  recipeId: RecipeId;
  weeklyTarget: number;
}

// The saved habit: mode "simple" has weeklyTarget null.
export interface PracticeHabit {
  dailyMinimum: string | null;
  mode: "simple" | "goal";
  name: string;
  weeklyTarget: number | null;
}

interface PracticeSession {
  boundHardwareUid: string | null;
  claimedAt: number | null;
  claimToken: string;
  createdAt: number;
  deviceId: string | null;
  expectedDeviceId: string | null;
  expiresAt: number;
  finalizedAt: number | null;
  flowKind: "onboarding" | "recovery";
  id: string;
  lastError: string | null;
  status: "awaiting_ap" | "awaiting_cloud" | "claimed" | "failed" | "cancelled" | "expired";
}

const SET_UP_SCENARIOS = new Set(["update", "same", "newer", "own_firmware", "wrong_password_saved", "unfinished", "unfinished_days", "started_over", "no_account_back"]);
// People who have a name others can see already.
const NAMED_SCENARIOS = new Set(["shown_before", "two_boards"]);
const PRACTICE_DEVICE_ID = "d0000000-0000-4000-8000-000000000001";
const SESSION_MINUTES = 15;
const PRESSED_AFTER_MS = 7_000;
// devices.weekly_target's schema default (20260308113000_init_addone_schema.sql).
const DEVICE_WEEKLY_TARGET_DEFAULT = 5;
const OTHER_HARDWARE_UID = "AK_FEDCBA9876543210FEDCBA98";
const OTHER_DEVICE_ID = "d0000000-0000-4000-8000-000000000888";
const GIVEN_AWAY_DEVICE_ID = "d0000000-0000-4000-8000-000000000999";

function json(status: number, body: unknown): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    status,
  });
}

function pgError(status: number, message: string, code = "P0001"): Response {
  return json(status, { code, details: null, hint: null, message });
}

export function createPracticeCloud(options: { hardwareUid: string; latencyMs?: number; now?: () => number; scenario: string }): PracticeCloud {
  assertPracticeHost();
  const { scenario } = options;
  const now = options.now ?? (() => Date.now());
  const fired = new Set<string>();
  const once = (key: string) => (fired.has(key) ? false : (fired.add(key), true));

  let tokenCounter = 0;
  let verifyCalls = 0;
  let access: string | null = null;
  let refreshToken: string | null = null;
  const world = {
    cancelled: 0,
    codesSent: 0,
    commands: [] as { deviceId: string; keys: string[] }[],
    profile: (NAMED_SCENARIOS.has(scenario)
      ? { display_name: "Alex Rivers", first_name: "Alex", last_name: "Rivers", username: scenario === "shown_before" ? "alexrivers" : null }
      : { display_name: "AddOne User", first_name: null, last_name: null, username: null }) as { display_name: string; first_name: string | null; last_name: string | null; username: string | null },
    boardsShown: (scenario === "shown_before" ? true : scenario === "private_before" ? false : null) as boolean | null,
    // A board set up before modes runs Weekly goal (Contract v1, board defaults).
    devices: SET_UP_SCENARIOS.has(scenario)
      ? [{ hardwareUid: options.hardwareUid, id: PRACTICE_DEVICE_ID, recipeEngine: 1, recipeId: "weekly_goal", weeklyTarget: DEVICE_WEEKLY_TARGET_DEFAULT } as PracticeDevice]
      : [],
    // A habit started in the app, until a board takes it.
    appHabit: scenario === "app_habit",
    daysKept: false,
    emailLifecycle: [] as Record<string, unknown>[],
    habits: {} as Record<string, PracticeHabit>,
    sessions: [] as PracticeSession[],
  };
  // Device names as the cloud holds them (a new board is "AddOne").
  const deviceNames = new Map<string, string>();
  if (scenario === "another_unfinished") {
    world.devices.push({ hardwareUid: OTHER_HARDWARE_UID, id: OTHER_DEVICE_ID, recipeEngine: 1, recipeId: "weekly_goal", weeklyTarget: DEVICE_WEEKLY_TARGET_DEFAULT } as PracticeDevice);
  }
  const ownUnfinished = scenario === "unfinished" || scenario === "unfinished_days";
  if (ownUnfinished || scenario === "another_unfinished" || scenario === "no_longer_owned") {
    // The earlier setup: claimed an hour ago, the habit never named. In
    // no_longer_owned its board went to someone else since: the session row
    // stays this account's, the board does not.
    world.sessions.push({
      boundHardwareUid: ownUnfinished ? options.hardwareUid : scenario === "another_unfinished" ? OTHER_HARDWARE_UID : "AK_GIVENAWAY000",
      claimedAt: now() - 3_600_000,
      claimToken: "spent-practice-token",
      createdAt: now() - 3_660_000,
      deviceId: ownUnfinished ? PRACTICE_DEVICE_ID : scenario === "another_unfinished" ? OTHER_DEVICE_ID : GIVEN_AWAY_DEVICE_ID,
      expectedDeviceId: null,
      expiresAt: now() - 2_760_000,
      finalizedAt: null,
      flowKind: "onboarding",
      id: "5e550000-0000-4000-8000-0000000000aa",
      lastError: null,
      status: "claimed",
    });
  }

  const uuid = (n: number) => `5e550000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  let email = "you@example.com";
  const issue = () => {
    tokenCounter += 1;
    access = `practice-access-${tokenCounter}`;
    refreshToken = `practice-refresh-${tokenCounter}`;
    return {
      access_token: access,
      expires_at: Math.floor(now() / 1000) + 3600,
      expires_in: 3600,
      refresh_token: refreshToken,
      token_type: "bearer",
      user: { email },
    };
  };
  const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  const row = (s: PracticeSession) => ({
    bound_hardware_uid: s.boundHardwareUid,
    claimed_at: iso(s.claimedAt),
    created_at: iso(s.createdAt),
    device_id: s.deviceId,
    expires_at: new Date(s.expiresAt).toISOString(),
    finalized_at: iso(s.finalizedAt),
    flow_kind: s.flowKind,
    id: s.id,
    last_error: s.lastError,
    status: s.status,
  });
  const active = (s: PracticeSession) => (s.status === "awaiting_ap" || s.status === "awaiting_cloud") && s.expiresAt > now();

  // What the board last reported: a set-up board has kept its habit for ten
  // weeks; a new one is empty, and its button is pressed a few seconds after setup.
  const started = weekStartOf(addLocalDays(practiceToday(), -70));
  function practiceToday() {
    return getLogicalToday("Europe/Amsterdam", "04:00:00", new Date(now()));
  }
  function snapshotOf(device: PracticeDevice) {
    const today = practiceToday();
    const weekStart = weekStartOf(today);
    const todayRow = daysBetween(weekStart, today);
    const kept = SET_UP_SCENARIOS.has(scenario);
    const finished = world.sessions.find((s) => s.deviceId === device.id && s.finalizedAt !== null)?.finalizedAt;
    const pressed = finished != null && now() - finished > PRESSED_AFTER_MS;
    const board_days = Array.from({ length: 21 }, (_, week) =>
      Array.from({ length: 7 }, (_, day) => (week === 0 && day >= todayRow ? pressed && day === todayRow : kept && week <= 10 && (week * 5 + day * 3) % 7 < 5)),
    );
    const mode = device.recipeId === "simple" ? "simple" : "goal";
    return {
      board_days,
      created_at: new Date(now()).toISOString(),
      current_week_start: weekStart,
      day_log: null,
      generated_at: new Date(now()).toISOString(),
      settings: { anchor_date: kept ? started : today, recipe: recipeForMode(mode), recipe_caps: 1 },
      today_row: todayRow,
      week_targets: null,
    };
  }

  function rpc(name: string, args: Record<string, unknown>): Response {
    const find = () => world.sessions.find((s) => s.id === args.p_session_id);
    switch (name) {
      case "create_device_onboarding_session": {
        const flow = args.p_flow_kind === "recovery" ? "recovery" : "onboarding";
        const expected = typeof args.p_expected_device_id === "string" ? args.p_expected_device_id : null;
        if (flow === "recovery" && (!expected || !world.devices.some((d) => d.id === expected))) {
          return pgError(400, "Only the owner can recover that device.");
        }
        for (const s of world.sessions) {
          if (active(s)) {
            s.status = "cancelled";
            s.lastError = "Superseded by a newer onboarding session.";
          }
        }
        const id = uuid(world.sessions.length + 1);
        const claimToken = Array.from({ length: 36 }, (_, i) => "0123456789abcdef"[(i * 7 + world.sessions.length * 13) % 16]).join("");
        const session: PracticeSession = {
          boundHardwareUid: null,
          claimedAt: null,
          claimToken,
          createdAt: now(),
          deviceId: null,
          expectedDeviceId: flow === "recovery" ? expected : null,
          expiresAt: now() + SESSION_MINUTES * 60_000,
          finalizedAt: null,
          flowKind: flow,
          id,
          lastError: null,
          status: "awaiting_ap",
        };
        world.sessions.push(session);
        if (scenario === "expired_sign_in" && once("expire")) {
          // The next call finds the sign-in gone, and it cannot be renewed.
          access = null;
          refreshToken = null;
        }
        return json(200, [
          { claim_token: claimToken, created_at: new Date(now()).toISOString(), expires_at: row(session).expires_at, flow_kind: flow, hardware_profile_hint: args.p_hardware_profile_hint ?? null, id, status: "awaiting_ap" },
        ]);
      }
      case "bind_device_onboarding_session": {
        const s = find();
        if (!s) return pgError(400, "Onboarding session not found.");
        if (!active(s)) return pgError(400, "Onboarding session is no longer active.");
        if (s.boundHardwareUid && s.boundHardwareUid !== args.p_hardware_uid) return pgError(400, "Onboarding session is already bound to another board.");
        s.boundHardwareUid = String(args.p_hardware_uid);
        return json(200, row(s));
      }
      case "mark_device_onboarding_waiting": {
        const s = find();
        if (!s) return pgError(400, "Onboarding session not found.");
        if (active(s)) s.status = "awaiting_cloud";
        return json(200, row(s));
      }
      case "cancel_device_onboarding_session": {
        const s = find();
        if (!s) return pgError(400, "Onboarding session not found.");
        if (active(s)) {
          s.status = "cancelled";
          s.lastError = typeof args.p_reason === "string" ? args.p_reason : "Cancelled from the app.";
          world.cancelled += 1;
        }
        return json(200, row(s));
      }
      case "update_active_habit_metadata_from_app": {
        // Much simplified from the SQL (20260426072500 and the modes contract):
        // the owner check, the target rule (null = Simple, only on a board with
        // a recipe engine), the upsert, and a command only for what changed.
        const deviceId = String(args.p_device_id ?? "");
        if (scenario === "save_sign_in_expires" && once("save_expire")) {
          access = null;
          refreshToken = null;
          return json(401, { code: "PGRST301", details: null, hint: null, message: "JWT expired" });
        }
        // The board left the account (a transfer after a reset) before its habit.
        if (scenario === "no_longer_owned" && once("given_away")) world.devices = world.devices.filter((d) => d.id !== deviceId);
        const device = world.devices.find((d) => d.id === deviceId);
        if (!device) return pgError(400, "Only the owner can update habit metadata for this device.");
        const target = args.p_weekly_target;
        const simple = target === null || target === undefined;
        if (!simple && (typeof target !== "number" || !Number.isInteger(target) || target < 1 || target > 7)) return pgError(400, "Weekly target must be between 1 and 7.");
        if (simple && device.recipeEngine < 1) return pgError(400, "This board needs a firmware update before it can use Simple.");
        if (scenario === "name_save_fails" && once("name_save")) return pgError(503, "upstream request timeout", "PGRST000");
        const name = (typeof args.p_habit_name === "string" ? args.p_habit_name.trim() : "") || "Habit Name";
        const dailyMinimum = (typeof args.p_daily_minimum === "string" ? args.p_daily_minimum.trim() : "") || null;
        const previous = world.habits[deviceId];
        const keys: string[] = [];
        if ((deviceNames.get(deviceId) ?? "AddOne") !== name) keys.push("name");
        // The patch can name the mode (recipe_id, never forwarded to the board);
        // 1..7 without it keeps the current mode. A mode change queues
        // apply_board_recipe; a board without an engine only ever gets settings.
        const patch = typeof args.p_settings_patch === "object" && args.p_settings_patch !== null ? (args.p_settings_patch as Record<string, unknown>) : {};
        if (patch.recipe_id !== undefined && patch.recipe_id !== "simple" && patch.recipe_id !== "weekly_goal") return pgError(400, "settings_patch.recipe_id must be simple or weekly_goal.");
        if (simple && patch.recipe_id === "weekly_goal") return pgError(400, "Weekly goal needs a weekly target between 1 and 7.");
        const recipeId: RecipeId = simple ? "simple" : device.recipeEngine < 1 ? "weekly_goal" : ((patch.recipe_id as RecipeId | undefined) ?? device.recipeId);
        const recipeChanged = device.recipeId !== recipeId;
        if (recipeChanged) keys.push("recipe");
        // As the SQL: the board's weekly target before is devices.weekly_target
        // (kept as the remembered goal in Simple).
        else if (!simple && device.weeklyTarget !== target) keys.push("weekly_target");
        // Settings patch keys go to the board as they are (timezone, palette).
        for (const key of Object.keys(patch)) if (key === "timezone" || key === "day_reset_time" || key === "palette_preset") keys.push(key);
        if (!simple) device.weeklyTarget = target as number;
        device.recipeId = recipeId;
        const firstHabit = !previous;
        world.habits[deviceId] = { dailyMinimum, mode: recipeId === "simple" ? "simple" : "goal", name, weeklyTarget: recipeId === "simple" ? null : device.weeklyTarget };
        deviceNames.set(deviceId, name);
        if (keys.length > 0) world.commands.push({ deviceId, keys });
        return json(200, {
          command_id: keys.length > 0 ? uuid(900 + world.commands.length) : null,
          daily_minimum: dailyMinimum,
          device_id: deviceId,
          habit_name: name,
          habit_started_on_local: firstHabit ? new Date(now()).toISOString().slice(0, 10) : null,
          history_era: 1,
          recipe_command_id: recipeChanged ? uuid(800 + world.commands.length) : null,
          recipe_id: recipeId,
          status: keys.length > 0 ? "queued" : null,
          // The goal number, the remembered one in Simple; never null.
          weekly_target: device.weeklyTarget,
        });
      }
      // A new person's first board: shown under the name given on the habit step.
      case "list_device_history_metrics_for_user":
        return json(
          200,
          world.devices.map((d) => ({
            current_habit_started_on_local: SET_UP_SCENARIOS.has(scenario) ? started : practiceToday(),
            current_weekly_target: d.weeklyTarget,
            device_id: d.id,
            history_era_started_at: null,
            visible_week_targets: null,
          })),
        );
      case "get_my_board_choice":
        return json(200, { answered: world.boardsShown !== null, boards: scenario === "two_boards" ? 2 : 1, first_board: scenario !== "two_boards", needs_name: world.profile.display_name === "AddOne User", shown: world.boardsShown === true });
      case "set_my_boards_shown":
        if (scenario === "name_refused" && once("name")) return json(200, { status: "display_name_unavailable" });
        if ((scenario === "show_fails" || scenario === "habit_stays_fails") && once("show")) return pgError(500, "Something went wrong.", "XX000");
        if (typeof args.p_display_name === "string") world.profile.display_name = args.p_display_name;
        world.boardsShown = args.p_shown === true;
        if (scenario === "show_lost" && once("answer")) return pgError(503, "The answer got lost.", "XX000");
        return json(200, { status: "ok" });
      case "keep_board_days_from_app":
        world.daysKept = true;
        return json(200, {});
      case "restore_current_board_to_device_from_app":
        world.commands.push({ deviceId: String(args.p_device_id), keys: ["restore"] });
        return json(200, { status: "queued" });
      case "move_app_habit_to_board":
        if (scenario.startsWith("habit_stays")) return pgError(400, "This board has days of its own.");
        world.appHabit = false;
        world.commands.push({ deviceId: String(args.p_target_device_id), keys: ["restore"] });
        return json(200, { status: "queued" });
      case "mark_first_habit_created_for_email_lifecycle":
        world.emailLifecycle.push({ ...args });
        return json(200, { ok: true });
      case "complete_device_onboarding_session": {
        const s = find();
        if (!s) return pgError(400, "Onboarding session not found.");
        if (s.status !== "claimed") return pgError(400, "Only claimed onboarding sessions can be finalized.");
        if (scenario === "finalize_fails" && once("finalize")) return pgError(503, "upstream request timeout", "PGRST000");
        s.finalizedAt = s.finalizedAt ?? now();
        return json(200, row(s));
      }
      default:
        return pgError(404, `Could not find the function public.${name}`, "PGRST202");
    }
  }

  async function handle(url: URL, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    if (headers.get("apikey") !== PRACTICE_ANON_KEY) return json(401, { message: "No API key found in request" });
    const body = typeof init.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const path = url.pathname;

    if (path === "/auth/v1/otp") {
      world.codesSent += 1;
      return json(200, {});
    }
    if (path === "/auth/v1/verify") {
      verifyCalls += 1;
      // The page tries each code as "email" then "signup" (as the app does):
      // the first attempt is both calls.
      if ((scenario === "wrong_code" && verifyCalls <= 2) || body.token !== PRACTICE_CODE) {
        return json(403, { code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" });
      }
      if (typeof body.email === "string") email = body.email;
      return json(200, issue());
    }
    if (path === "/auth/v1/token") {
      if (!refreshToken || body.refresh_token !== refreshToken) {
        return json(400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token: Refresh Token Not Found" });
      }
      return json(200, issue());
    }
    if (path === "/auth/v1/logout") {
      access = null;
      refreshToken = null;
      return new Response(null, { status: 204 });
    }

    if (!access || headers.get("Authorization") !== `Bearer ${access}`) {
      return json(401, { code: "PGRST301", details: null, hint: null, message: "JWT expired" });
    }
    if (path === "/auth/v1/user") return json(200, { email, id: PRACTICE_USER_ID });
    if (path === "/rest/v1/profiles") {
      // A friend's row comes along when the call does not name its own.
      const own = url.searchParams.get("user_id") === `eq.${PRACTICE_USER_ID}`;
      if (init.method === "PATCH") {
        if (!own) return pgError(403, "new row violates row-level security policy", "42501");
        if ("username" in (body as object) && (scenario === "username_refused" || (scenario === "username_taken" && once("username")))) return pgError(409, "This username is not available.", "23505");
        if ("username" in (body as object) && scenario === "username_elsewhere") world.profile.username = "alex_r";
        // username=is.null: no row changes for someone who has one.
        if (url.searchParams.get("username") !== "is.null" || !world.profile.username) Object.assign(world.profile, body);
        return new Response(null, { status: 204 });
      }
      return json(200, own ? [world.profile] : [{ display_name: "A friend", first_name: "A", last_name: "Friend" }, world.profile]);
    }
    if (path.startsWith("/rest/v1/rpc/")) return rpc(decodeURIComponent(path.slice("/rest/v1/rpc/".length)), body);
    if (path === "/rest/v1/devices" && url.searchParams.has("in_app")) return json(200, world.appHabit || scenario.startsWith("habit_stays") ? [{ board_id: uuid(700) }] : []);
    if (path === "/rest/v1/devices") {
      // Owner-only RLS: only this account's boards. hardware_uid=eq.<uid> or id=in.(<ids>).
      const uid = url.searchParams.get("hardware_uid");
      const ids = url.searchParams.get("id");
      const wanted = ids?.startsWith("in.(") ? new Set(ids.slice(4, -1).split(",")) : null;
      return json(
        200,
        world.devices
          .filter((d) => (uid === null || d.hardwareUid === uid.replace(/^eq\./, "")) && (wanted === null || wanted.has(d.id)))
          .map((d) => ({
            day_reset_time: "04:00:00",
            hardware_uid: d.hardwareUid,
            id: d.id,
            last_factory_reset_at: null,
            palette_custom: {},
            palette_preset: "classic",
            recipe_engine: d.recipeEngine,
            recipe_id: d.recipeId,
            recovery_state: (scenario === "started_over" || scenario === "unfinished_days" || scenario === "no_account_back") && !world.daysKept ? "recovering" : "ready",
            timezone: "Europe/Amsterdam",
            week_start: "monday",
            weekly_target: d.weeklyTarget,
          })),
      );
    }
    if (path === "/rest/v1/device_runtime_snapshots") {
      const device = world.devices.find((d) => `eq.${d.id}` === url.searchParams.get("device_id"));
      return json(200, device ? [snapshotOf(device)] : []);
    }
    if (path === "/rest/v1/device_onboarding_sessions") {
      // Owner-only RLS: every practice session is this account's. Filters:
      // id=eq.<id> or status=eq.<status>; order claimed_at desc, then created_at desc.
      const id = url.searchParams.get("id");
      const status = url.searchParams.get("status");
      const rows = world.sessions
        .filter((s) => (id === null || (id.startsWith("in.(") ? id.slice(4, -1).split(",").includes(s.id) : s.id === id.replace(/^eq\./, ""))) && (status === null || s.status === status.replace(/^eq\./, "")))
        .sort((a, b) => (b.claimedAt ?? -Infinity) - (a.claimedAt ?? -Infinity) || b.createdAt - a.createdAt)
        .slice(0, Number(url.searchParams.get("limit") ?? "1000"));
      return json(200, rows.map(row));
    }
    return json(404, { message: "Not found" });
  }

  return {
    async fetch(url: string, init: RequestInit) {
      // A little latency, so the page's busy states show.
      await new Promise((resolve) => setTimeout(resolve, options.latencyMs ?? 120));
      return handle(new URL(url), init);
    },
    redeem({ claimToken, hardwareUid, recipe, sessionId }) {
      const s = world.sessions.find((candidate) => candidate.id === sessionId);
      if (!s || s.claimToken !== claimToken) return { kind: "failed", message: "The setup session is invalid or already used.", reason: "session_invalid" };
      if (s.status === "claimed") return { kind: "claimed" };
      if (!active(s)) return { kind: "failed", message: "The setup session expired. Start setup again in the app.", reason: "session_expired" };
      const refuse = (reason: string, message: string): ClaimResult => {
        s.status = "failed";
        s.lastError = message;
        return { kind: "failed", message, reason };
      };
      if (scenario === "registration_closed") return refuse("registration_closed", "New boards cannot be added right now.");
      if (scenario === "claim_refused") return refuse("registration_limit", "Too many new boards are being added right now. Try again tomorrow.");
      if (scenario === "owned_elsewhere" || (scenario === "no_account_back" && email === "other@example.com")) {
        return refuse("owned_by_other_account", "This board belongs to another account. The owner can remove it in the app, or you can wipe the board to start fresh.");
      }
      if (s.flowKind === "recovery") {
        if (!world.devices.some((d) => d.id === s.expectedDeviceId && d.hardwareUid === hardwareUid)) {
          return { kind: "failed", message: "This setup session is for a different board.", reason: "session_bound_to_other_board" };
        }
      } else if (!world.devices.some((d) => d.hardwareUid === hardwareUid)) {
        if (!s.boundHardwareUid) return { kind: "retry", reason: "session_not_bound" };
        if (s.boundHardwareUid !== hardwareUid) return { kind: "failed", message: "This setup session is for a different board.", reason: "session_bound_to_other_board" };
        world.devices.push({
          hardwareUid,
          id: `d0000000-0000-4000-8000-${(world.devices.length + 2).toString(16).padStart(12, "0")}`,
          // Until the board says otherwise: an old board (no engine, Weekly goal).
          recipeEngine: 0,
          recipeId: "weekly_goal",
          weeklyTarget: DEVICE_WEEKLY_TARGET_DEFAULT,
        });
        // A new board's habit is "Day one" (what the board already runs).
        deviceNames.set(world.devices[world.devices.length - 1].id, "Day one");
      }
      // The board's mode, as its first snapshot reports it.
      const claimed = world.devices.find((d) => d.hardwareUid === hardwareUid);
      if (claimed && recipe) {
        claimed.recipeEngine = recipe.engine;
        claimed.recipeId = recipe.id;
      }
      s.status = "claimed";
      s.claimedAt = now();
      s.deviceId = s.flowKind === "recovery" ? s.expectedDeviceId : (world.devices.find((d) => d.hardwareUid === hardwareUid)?.id ?? null);
      s.lastError = null;
      return { kind: "claimed" };
    },
    world,
  };
}
