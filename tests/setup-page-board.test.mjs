import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The setup page's board panel (web/setup/src/page-rules.ts): the drawing of
// the board shows only what the real board shows, the step list's status
// texts, "Step N of M" and the phone's board line.

let m;
let cleanup = async () => undefined;

before(async () => {
  m = await loadWebSetupModules();
  cleanup = m.cleanup;
});

after(async () => {
  await cleanup();
});

const facts = (extra = {}) => ({
  boardEvent: null,
  flow: "onboarding",
  info: null,
  linkLost: false,
  namingResumed: false,
  namingThisBoard: false,
  plan: null,
  refused: false,
  usbUnavailable: false,
  wifiSent: false,
  ...extra,
});
const setupInfo = { ready_for_tracking: false, state: "SetupRecovery", wifi_connected: false };
const trackingInfo = { ready_for_tracking: true, state: "Tracking", wifi_connected: true };
const CENTRE = { col: 10, row: 4 };

// --- What the board on the page draws -------------------------------------------------

const ALL_STATES = ["choose_path", "unsupported_browser", "connecting", "probing", "plan_ready", "flashing", "reading_board", "local_setup", "sending_local", "checking_home", "home_wifi", "joining_home", "signing_in", "creating_session", "binding", "choosing_wifi", "sending", "waiting_for_board", "checking_claim", "checking_account", "checking_days", "naming", "saving_habit", "finalizing", "done", "failed"];
const draw = (name, extra) => m.pageRules.boardPicture(name, facts(extra));
const at = (pixels) => pixels.map(({ col, row }) => `${row},${col}`).sort();
const MARK = ["3,12", "4,11", "4,9", "5,10"];

test("no board connected: the AddOne mark, four lights, as the page's own", () => {
  for (const name of ["choose_path", "connecting", "unsupported_browser"]) {
    const picture = draw(name);
    assert.equal(picture.by, "page", name);
    assert.equal(picture.caption, "not_connected");
    assert.deepEqual(at(picture.pixels), MARK);
  }
});

test("the check: one light runs over the board, through the AddOne mark", () => {
  const picture = draw("probing");
  assert.equal(picture.motion, "scan");
  assert.equal(picture.pixels.length, 21);
  assert.deepEqual(picture.pixels.map((pixel) => pixel.col), Array.from({ length: 21 }, (_, col) => col));
  assert.ok(MARK.every((spot) => at(picture.pixels).includes(spot)));
});

test("the install builds up week by week, never lights the whole board and never claims to be the board's lights", () => {
  const lit = (progress) => draw("flashing", { progress }).pixels;
  assert.deepEqual(at(lit(0)), ["0,0"]); // the first day starts to fall
  assert.deepEqual(at(lit(0.9399)).filter((spot) => spot.startsWith("7,")).length, 21);
  assert.deepEqual(at(lit(1)), MARK);
  assert.ok(lit(1).every((pixel) => pixel.color === "day"));
  assert.deepEqual(at(lit(7)), MARK);
  for (let step = 0; step <= 2000; step += 1) {
    const pixels = lit(step / 2000);
    assert.ok(pixels.length >= 1 && pixels.length <= 28, `${pixels.length} lights at ${step / 20} %`);
    assert.ok(pixels.filter((pixel) => pixel.color === "day").length <= 7);
    assert.equal(new Set(at(pixels)).size, pixels.length, "one light per place");
    assert.ok(pixels.every(({ col, level, row }) => col >= 0 && col < 21 && row >= 0 && row < 8 && Number.isInteger(level) && level >= 77 && level <= 255));
  }
  assert.equal(draw("flashing", { progress: 0.5 }).by, "page");
  assert.match(m.copy.BOARD_CAPTIONS.installing, /until it restarts/);
  assert.match(m.copy.INSTALLING_LINE, /two minutes/);
});

test("the install's frames, for the firmware's copy of the pattern", async () => {
  const frames = JSON.parse(await readFile(new URL("./fixtures/install-lights.json", import.meta.url), "utf8"));
  assert.ok(frames.length >= 20);
  for (const { lights, progress } of frames) {
    const now = draw("flashing", { progress: progress / 10000 }).pixels.map(({ col, color, level, row }) => [row, col, color === "goal" ? "green" : "white", level]);
    assert.deepEqual(now, lights, `at ${progress}`);
  }
});

test("starting: the board's own four lights, one after the other in its own colours", () => {
  const picture = draw("reading_board");
  assert.equal(picture.motion, "start");
  assert.deepEqual(picture.pixels.map(({ col, row }) => [row, col]), [[4, 9], [5, 10], [4, 11], [3, 12]]);
  assert.equal(new Set(picture.pixels.map((pixel) => pixel.color)).size, 4);
});

test("an empty chip: all off, and that is what the board shows", () => {
  assert.deepEqual(draw("plan_ready", { plan: { erasePreTicked: true, kind: "install" } }), { by: "board", caption: "empty", pixels: [] });
  const other = draw("plan_ready", { plan: { erasePreTicked: false, kind: "update" } });
  assert.equal(other.by, "page");
  assert.deepEqual(other.pixels, []);
});

test("a new board in setup shows the blue light in the middle and the four corners, until it was sent a Wi-Fi", () => {
  for (const name of ["signing_in", "checking_account", "creating_session", "binding", "choosing_wifi", "sending"]) {
    const picture = draw(name, { info: setupInfo });
    assert.equal(picture.caption, "setup", name);
    assert.equal(picture.by, "board");
    assert.deepEqual(at(picture.pixels), ["0,0", "0,20", "4,10", "7,0", "7,20"]);
    assert.deepEqual(picture.pixels.filter((pixel) => pixel.color === "setup"), [{ ...CENTRE, color: "setup" }]);
  }
  const middle = [{ ...CENTRE, color: "setup" }];
  assert.deepEqual(draw("choosing_wifi", { info: setupInfo, wifiSent: true }).pixels, middle);
  assert.deepEqual(draw("choosing_wifi", { boardEvent: { event: "wifi_failed" }, info: setupInfo }).pixels, middle);
  assert.deepEqual(draw("choosing_wifi", { info: { ...setupInfo, ready_for_tracking: true } }).pixels, middle);
  assert.equal(m.pageRules.LED_RGB.setup, "#4692ff"); // kRecoveryCenterColor (70, 146, 255)
  assert.equal(m.pageRules.LED_RGB.corner, "#3cd6d7"); // (60, 214, 215)
});

test("a set-up board: its days when the account has them, else none", () => {
  const set = { flow: "recovery", info: trackingInfo };
  assert.deepEqual(draw("choosing_wifi", set), { by: "page", caption: "keeps_days", pixels: [] });
  const live = [{ col: 0, color: "#ffffff", row: 2 }];
  for (const name of ["choosing_wifi", "done"]) assert.deepEqual(draw(name, { ...set, live }), { by: "board", caption: "days", pixels: live }, name);
  assert.deepEqual(draw("plan_ready", { live, plan: { erasePreTicked: false, kind: "update" } }).pixels, live);
});

test("a board without the time shows the exclamation mark and the Wi-Fi sign in its colour", () => {
  const off = draw("signing_in", { info: { state: "TimeInvalid", wifi_connected: false } });
  assert.equal(off.caption, "time");
  assert.equal(off.by, "board");
  assert.equal(off.pixels.filter((pixel) => pixel.color === "alert").length, 7);
  assert.ok(off.pixels.filter((pixel) => pixel.color !== "alert").every((pixel) => pixel.color === "wifi_waiting"));
  const on = draw("signing_in", { info: { state: "TimeInvalid", wifi_connected: true } });
  assert.ok(on.pixels.some((pixel) => pixel.color === "wifi_on"));
});

test("an unknown firmware state draws nothing", () => {
  for (const state of [undefined, null, "setup", "Unknown"]) {
    assert.deepEqual(draw("choosing_wifi", { info: { state } }), { by: "page", caption: "unknown", pixels: [] }, String(state));
  }
});

test("joining: the middle light pulses blue, then turns green once the board is on the network", () => {
  const joining = draw("waiting_for_board", { info: setupInfo, wifiSent: true });
  assert.deepEqual(joining.pixels, [{ ...CENTRE, color: "setup", pulse: true }]);
  assert.equal(joining.caption, "joining");
  for (const event of ["wifi_connected", "claim_retry"]) {
    assert.deepEqual(draw("waiting_for_board", { boardEvent: { event }, info: setupInfo, wifiSent: true }).pixels, [{ ...CENTRE, color: "joined" }], event);
  }
  // A board still trying after a failed join pulses on.
  assert.equal(draw("waiting_for_board", { boardEvent: { event: "wifi_failed" } }).caption, "joining");
  // Unplugged while joining: the page cannot see it.
  assert.deepEqual(draw("waiting_for_board", { linkLost: true }), { by: "page", caption: "unplugged", pixels: [] });
});

test("the habit step shows what the goal means, one week, and no made-up history", () => {
  for (const name of ["naming", "saving_habit", "finalizing", "local_setup", "sending_local"]) {
    for (const weeklyTarget of [1, 3, 7]) {
      const picture = draw(name, { habit: { weeklyTarget }, info: setupInfo, wifiSent: true });
      assert.equal(picture.by, "page", name);
      assert.equal(picture.caption, "habit_goal");
      assert.equal(picture.pixels.filter((pixel) => pixel.color === "day").length, weeklyTarget);
      assert.deepEqual(picture.pixels.at(-1), { col: 0, color: "goal", row: 7 });
      assert.ok(picture.pixels.every((pixel) => pixel.col === 0));
    }
    const simple = draw(name, { habit: { weeklyTarget: null }, info: setupInfo });
    assert.equal(simple.caption, "habit_simple");
    assert.deepEqual(simple.pixels, [{ col: 0, color: "day", row: 0 }]);
  }
});

test("a finished new board waits for the button; the first day comes from the account", () => {
  const done = { info: setupInfo, todayRow: 2, wifiSent: true };
  const goal = draw("done", { ...done, habit: { weeklyTarget: 3 } });
  assert.deepEqual(goal, { by: "page", caption: "press", pixels: [{ col: 0, color: "day", pulse: true, row: 2 }] });
  assert.equal(draw("done", { ...done, habit: { weeklyTarget: null } }).pixels[0].row, 0);
  assert.equal(draw("done", { ...done, habit: { weeklyTarget: 3 }, live: [] }).caption, "press");
  const live = [{ col: 0, color: "#ffffff", row: 2 }];
  assert.deepEqual(draw("done", { ...done, habit: { weeklyTarget: 3 }, live }), { by: "board", caption: "today_done", pixels: live });
  // Set up before, or its days came back: they are not an empty board.
  assert.equal(draw("done", { flow: "recovery", info: trackingInfo, wifiSent: true }).caption, "keeps_days");
  assert.equal(draw("done", { daysRestored: true, info: setupInfo, wifiSent: true }).caption, "keeps_days");
});

test("failures draw nothing they cannot know", () => {
  assert.equal(draw("failed").caption, "not_connected");
  assert.deepEqual(draw("failed", { info: setupInfo }), { by: "page", caption: "stopped", pixels: [] });
  assert.equal(draw("done", { info: setupInfo, refused: true, wifiSent: true }).by, "page");
});

test("every state draws lights that exist, in colours the page knows, with a caption", () => {
  const variants = [{}, { info: setupInfo }, { flow: "recovery", info: trackingInfo, wifiSent: true }, { info: setupInfo, wifiSent: true }, { usbUnavailable: true }];
  for (const name of ALL_STATES) {
    for (const variant of variants) {
      const picture = draw(name, variant);
      assert.ok(picture.caption in m.copy.BOARD_CAPTIONS, `${name}: ${picture.caption}`);
      assert.equal(new Set(at(picture.pixels)).size, picture.pixels.length, `${name}: one light once`);
      for (const pixel of picture.pixels) {
        assert.ok(pixel.row >= 0 && pixel.row < 8 && pixel.col >= 0 && pixel.col < 21);
        assert.ok(pixel.color in m.pageRules.LED_RGB);
      }
    }
  }
});

// --- The board's days, from the account -------------------------------------------------

function account({ device = {}, metrics = {}, pressed = false, snapshot = {} } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const row = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const weekStart = new Date(Date.parse(`${today}T00:00:00Z`) - row * 86_400_000).toISOString().slice(0, 10);
  const days = Array.from({ length: 21 }, () => Array(7).fill(false));
  if (pressed) days[0][row] = true;
  return {
    row,
    rpc: async () => [{ current_habit_started_on_local: today, current_weekly_target: 3, device_id: "d1", history_era_started_at: null, visible_week_targets: null, ...metrics }],
    select: async (table) =>
      table === "devices"
        ? device === null ? [] : [{ day_reset_time: "00:00:00", id: "d1", palette_custom: {}, palette_preset: "classic", recipe_engine: 1, recipe_id: "weekly_goal", timezone: "UTC", week_start: "monday", weekly_target: 3, ...device }]
        : snapshot === null ? [] : [{ board_days: days, created_at: new Date().toISOString(), current_week_start: weekStart, day_log: null, generated_at: new Date().toISOString(), settings: {}, today_row: row, week_targets: null, ...snapshot }],
  };
}

test("live days: an empty new board, then today's light after the button", async () => {
  assert.deepEqual(await m.live.readLiveBoard(account(), "AK_1"), []);
  const pressed = account({ pressed: true });
  assert.deepEqual(await m.live.readLiveBoard(pressed, "AK_1"), [{ col: 0, color: "#FFFFFF", row: pressed.row }]);
  // In the board's own colours.
  assert.equal((await m.live.readLiveBoard(account({ device: { palette_preset: "amber" }, pressed: true }), "AK_1"))[0].color, "#3FBCFF");
});

test("live days: nothing for another account's board, no report yet, or a report from before a reset", async () => {
  assert.equal(await m.live.readLiveBoard(account({ device: null }), "AK_1"), null);
  assert.equal(await m.live.readLiveBoard(account({ snapshot: null }), "AK_1"), null);
  assert.equal(await m.live.readLiveBoard(account({ device: { recovery_state: "recovering" } }), "AK_1"), null);
  const old = "2026-01-01T00:00:00Z";
  assert.equal(await m.live.readLiveBoard(account({ metrics: { history_era_started_at: new Date().toISOString() }, snapshot: { created_at: old, generated_at: old } }), "AK_1"), null);
});

// --- The step list's status texts ---------------------------------------------------

const statusFacts = (extra = {}) => ({ flashed: false, foundVersion: null, habitName: null, linkLost: false, plan: null, ssid: null, ...extra });
const words = (label, mark, name, extra) => {
  const said = m.pageRules.stepStatus(label, mark, name, statusFacts(extra));
  return said ? m.copy.stepStatusWords(said.key, said.text) : null;
};

test("steps still to come say nothing; the current one says what is happening", () => {
  assert.equal(words("Wi-Fi", "todo", "signing_in"), null);
  assert.equal(words("Connect", "current", "choose_path"), "Not connected");
  assert.equal(words("Connect", "current", "connecting"), "Choosing");
  assert.equal(words("Check", "current", "probing"), "Checking");
  assert.equal(words("Install", "current", "flashing"), "Installing");
  assert.equal(words("Install", "current", "reading_board"), "Restarting");
  assert.equal(words("Sign in", "current", "signing_in"), "Your email");
  assert.equal(words("Wi-Fi", "current", "binding"), "Linking");
  assert.equal(words("Wi-Fi", "current", "choosing_wifi"), "Choosing");
  assert.equal(words("Wi-Fi", "current", "waiting_for_board"), "Joining");
  assert.equal(words("Habit", "current", "naming"), "Naming");
  assert.equal(words("Habit", "current", "finalizing"), "Saving");
  assert.equal(words("Done", "current", "done"), "All done");
  assert.equal(words("Install", "current", "failed"), "Stopped");
});

test("done steps say what the board confirmed, in its own or the user's words", () => {
  assert.equal(words("Connect", "done", "probing"), "On USB");
  assert.equal(words("Connect", "done", "waiting_for_board", { linkLost: true }), "Unplugged");
  assert.equal(words("Check", "done", "flashing", { foundVersion: "1.0.2", plan: { addOneSeen: true, erasePreTicked: false, kind: "update" } }), "AddOne 1.0.2");
  assert.equal(words("Check", "done", "flashing", { plan: { addOneSeen: false, erasePreTicked: true, kind: "install" } }), "Empty");
  assert.equal(words("Check", "done", "flashing", { plan: { addOneSeen: false, erasePreTicked: false, kind: "install" } }), "Other firmware");
  assert.equal(words("Install", "done", "signing_in", { flashed: true }), "Installed");
  assert.equal(words("Install", "done", "signing_in", { flashed: false }), "Up to date");
  assert.equal(words("Sign in", "done", "choosing_wifi"), "Signed in");
  assert.equal(words("Wi-Fi", "done", "naming", { ssid: "<b>Home</b>" }), "<b>Home</b>");
  assert.equal(words("Wi-Fi", "done", "naming"), "On Wi-Fi");
  assert.equal(words("Habit", "done", "done", { habitName: "Read" }), "Read");
});

test("Step N of M comes from the same bar, so a Wi-Fi change counts its own steps", () => {
  const barFacts = { flow: "recovery", habit: null, usbUnavailable: false };
  const change = m.pageRules.stepBar("choosing_wifi", barFacts, { labels: null, step: "Sign in" });
  assert.deepEqual(m.pageRules.stepPosition(change.items), { count: 6, index: 5 });
  const fresh = m.pageRules.stepBar("choosing_wifi", { ...barFacts, flow: "onboarding" }, { labels: null, step: "Sign in" });
  assert.deepEqual(m.pageRules.stepPosition(fresh.items), { count: 7, index: 5 });
  assert.equal(m.copy.stepOfWords(5, 7), "Step 5 of 7");
  assert.equal(m.pageRules.stepPosition([]), null);
});
