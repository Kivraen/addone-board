// Several boards on one account (stage C2): board order, the home pages, which page is shown,
// the cap, the selected board when boards come and go, and per-board isolation of the pending
// check-in state.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

let boards;
let readModel;
let mockData;
let cleanup = async () => undefined;

before(async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-owned-boards-"));
  cleanup = async () => rm(tempDir, { force: true, recursive: true });

  async function transpileIntoTemp(sourcePath, outputFile, replacements = []) {
    let source = await readFile(sourcePath, "utf8");
    for (const [from, to] of replacements) {
      source = source.replaceAll(from, to);
    }

    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    const outputPath = path.join(tempDir, outputFile);
    await writeFile(outputPath, transpiled.outputText, "utf8");
    return outputPath;
  }

  await writeFile(
    path.join(tempDir, "stub-board.mjs"),
    "export function resolveHabitStartLocalDate(device) { return device.habitStartedOnLocal ?? null; }\n",
    "utf8",
  );
  await writeFile(path.join(tempDir, "stub-runtime-board-projection.mjs"), "export function startOfWeek(date) { return date; }\n", "utf8");
  await transpileIntoTemp(path.resolve("types/addone.ts"), "types-addone.mjs");
  const boardsPath = await transpileIntoTemp(path.resolve("lib/owned-boards.ts"), "owned-boards.mjs");
  await transpileIntoTemp(path.resolve("lib/device-history-view.ts"), "device-history-view.mjs", [
    ["@/lib/board", "./stub-board.mjs"],
    ["@/lib/runtime-board-projection", "./stub-runtime-board-projection.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  await transpileIntoTemp(path.resolve("lib/device-recovery.ts"), "device-recovery.mjs", [
    ["@/lib/owned-boards", "./owned-boards.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  const readModelPath = await transpileIntoTemp(path.resolve("lib/owned-device-read-model.ts"), "owned-device-read-model.mjs", [
    ["@/lib/device-history-view", "./device-history-view.mjs"],
    ["@/lib/device-recovery", "./device-recovery.mjs"],
    ["@/lib/owned-boards", "./owned-boards.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  const mockDataPath = await transpileIntoTemp(path.resolve("lib/mock-data.ts"), "mock-data.mjs", [
    ["@/lib/owned-boards", "./owned-boards.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);

  boards = await import(pathToFileURL(boardsPath).href);
  readModel = await import(pathToFileURL(readModelPath).href);
  mockData = await import(pathToFileURL(mockDataPath).href);
});

after(async () => {
  await cleanup();
});

const A = "device-a";
const B = "device-b";
const C = "device-c";
const TODAY = "2026-04-07";
const NOW = 1_000_000;

function makeDevice(overrides = {}) {
  return {
    accountRemovalState: "active",
    boardId: `board-${overrides.id ?? A}`,
    dailyMinimum: "Ten minutes",
    dateGrid: [["2026-04-06", TODAY]],
    days: [[true, false]],
    habitStartedOnLocal: "2026-04-06",
    id: A,
    isLive: true,
    lastSeenAt: "2026-04-07T10:00:00.000Z",
    lastSnapshotAt: "2026-04-07T10:00:00.000Z",
    lastSyncAt: "2026-04-07T10:00:00.000Z",
    logicalToday: TODAY,
    name: "Read",
    ownedSince: null,
    recordedDaysTotal: 1,
    recoveryState: "ready",
    runtimeRevision: 10,
    successfulWeeksTotal: 0,
    syncState: "online",
    today: { dayIndex: 1, weekIndex: 0 },
    weeklyTarget: 3,
    weekTargets: null,
    ...overrides,
  };
}

function makeOverlays(overrides = {}) {
  return {
    activeDeviceId: null,
    connectivityIssueByDevice: {},
    hiddenRemovingDeviceIds: {},
    isSetupOpen: false,
    lastReadyByDevice: {},
    onboardingDeviceId: null,
    onboardingSessionId: null,
    pendingMirrorByDevice: {},
    recoveryNeededRevisionByDevice: {},
    todayToggleSessionByDevice: {},
    ...overrides,
  };
}

function resolve({ fetched, mode = "cloud", overlays = {} }) {
  return readModel.resolveOwnedDeviceReadModel({ fetched, loaded: true, mode, now: NOW, overlays: makeOverlays(overlays) });
}

function session(overrides = {}) {
  return {
    confirmedAt: null,
    desiredState: true,
    localDate: TODAY,
    optimisticSnapshot: { days: [[true, true]], recordedDaysTotal: 2, successfulWeeksTotal: 0 },
    phase: "applying",
    rollbackSnapshot: { days: [[true, false]], recordedDaysTotal: 1, successfulWeeksTotal: 0 },
    startedAt: NOW,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------------------------

test("boards are ordered by claim date, oldest first", () => {
  const ordered = boards.orderOwnedDevices([
    { id: C, ownedSince: "2026-03-01T00:00:00Z" },
    { id: A, ownedSince: "2026-01-01T00:00:00Z" },
    { id: B, ownedSince: "2026-02-01T00:00:00Z" },
  ]);
  assert.deepEqual(ordered.map((device) => device.id), [A, B, C]);
});

test("boards with no claim date go last, and ties go by id, whatever order they came in", () => {
  const input = [
    { id: "z", ownedSince: null },
    { id: C, ownedSince: "2026-01-01T00:00:00Z" },
    { id: "y" },
    { id: B, ownedSince: "2026-01-01T00:00:00Z" },
    { id: "x", ownedSince: "not a date" },
  ];
  const expected = [B, C, "x", "y", "z"];
  assert.deepEqual(boards.orderOwnedDevices(input).map((device) => device.id), expected);
  assert.deepEqual(boards.orderOwnedDevices([...input].reverse()).map((device) => device.id), expected);
});

test("ordering leaves its input alone", () => {
  const input = [{ id: B, ownedSince: "2026-02-01T00:00:00Z" }, { id: A, ownedSince: "2026-01-01T00:00:00Z" }];
  boards.orderOwnedDevices(input);
  assert.deepEqual(input.map((device) => device.id), [B, A]);
});

test("the read model lists boards in home-page order and selects the oldest by default", () => {
  const model = resolve({
    fetched: [
      makeDevice({ id: B, ownedSince: "2026-02-01T00:00:00Z" }),
      makeDevice({ id: A, ownedSince: "2026-01-01T00:00:00Z" }),
    ],
  });
  assert.deepEqual(model.devices.map((device) => device.id), [A, B]);
  assert.equal(model.activeDevice.id, A);
  assert.deepEqual(model.activeDeviceIdCorrection, { deviceId: A });
});

test("demo mode is ordered the same way", () => {
  const model = resolve({
    fetched: [makeDevice({ id: B, ownedSince: "2026-02-01T00:00:00Z" }), makeDevice({ id: A, ownedSince: "2026-01-01T00:00:00Z" })],
    mode: "demo",
  });
  assert.deepEqual(model.devices.map((device) => device.id), [A, B]);
});

// ---------------------------------------------------------------------------------------------
// Pages and cap
// ---------------------------------------------------------------------------------------------

test("the cap is five boards", () => {
  assert.equal(boards.MAX_OWNED_BOARDS, 5);
  assert.equal(boards.canAddOwnedBoard(0), true);
  assert.equal(boards.canAddOwnedBoard(4), true);
  assert.equal(boards.canAddOwnedBoard(5), false);
  assert.equal(boards.canAddOwnedBoard(6), false);
});

test("no boards: no pages (the empty state is not a pager)", () => {
  assert.deepEqual(boards.buildHomePages([]), []);
});

test("one board: one page, no add page, no dots (Home is as it was; the settings add boards)", () => {
  const pages = boards.buildHomePages([A]);
  assert.deepEqual(pages.map((page) => page.kind), ["board"]);
  assert.equal(boards.showsHomePageDots(pages), false);
  assert.equal(boards.showsAddBoard(1), true);
});

test("the settings offer Add a board below the cap only", () => {
  assert.equal(boards.showsAddBoard(0), true);
  assert.equal(boards.showsAddBoard(4), true);
  assert.equal(boards.showsAddBoard(5), false);
});

test("the dock's action belongs to a board page only, never to the add page", () => {
  const pages = boards.buildHomePages([A, B]);
  assert.equal(boards.dockActionDeviceId(pages[0]), A);
  assert.equal(boards.dockActionDeviceId(pages[1]), B);
  assert.equal(pages[2].kind, "add");
  assert.equal(boards.dockActionDeviceId(pages[2]), null);
  assert.equal(boards.dockActionDeviceId(undefined), null);
});

test("the page indicator reads as an adjustable value", () => {
  const pages = boards.buildHomePages([A, B, C]);
  assert.equal(boards.homePageIndicatorValue(pages, 0), "Board 1 of 3");
  assert.equal(boards.homePageIndicatorValue(pages, 2), "Board 3 of 3");
  assert.equal(boards.homePageIndicatorValue(pages, 3), "Add a board");
  assert.equal(boards.homePageIndicatorValue(pages, 9), "");
});

const setupStartCases = [
  {
    name: "a claimed board still finishing is resumed, its session kept",
    devices: [{ id: A }, { id: B, pendingOnboardingFinalization: true }],
    session: { onboardingDeviceId: B, onboardingSessionId: "s1" },
    expected: { deviceId: B, kind: "resume" },
  },
  {
    name: "a claimed board the list has not fetched yet is resumed",
    devices: [{ id: A }],
    session: { onboardingDeviceId: B, onboardingSessionId: "s1" },
    expected: { deviceId: B, kind: "resume" },
  },
  {
    name: "a claimed board still finishing is resumed even at the cap (it is already counted)",
    devices: [{ id: A }, { id: B }, { id: C }, { id: "d" }, { id: "e", pendingOnboardingFinalization: true }],
    session: { onboardingDeviceId: "e", onboardingSessionId: "s1" },
    expected: { deviceId: "e", kind: "resume" },
  },
  {
    name: "a leftover session for a finished board is cleared and a new setup starts",
    devices: [{ id: A }, { id: B }],
    session: { onboardingDeviceId: B, onboardingSessionId: "s1" },
    expected: { kind: "start_new" },
  },
  {
    name: "an unclaimed session (no board yet) starts fresh",
    devices: [{ id: A }, { id: B }],
    session: { onboardingDeviceId: null, onboardingSessionId: "s1" },
    expected: { kind: "start_new" },
  },
  {
    name: "no session, below the cap: a new setup",
    devices: [{ id: A }],
    session: { onboardingDeviceId: null, onboardingSessionId: null },
    expected: { kind: "start_new" },
  },
  {
    name: "no session, at the cap: refused",
    devices: [{ id: A }, { id: B }, { id: C }, { id: "d" }, { id: "e" }],
    session: { onboardingDeviceId: null, onboardingSessionId: null },
    expected: { kind: "at_cap" },
  },
];

for (const testCase of setupStartCases) {
  test(`Add a board: ${testCase.name}`, () => {
    assert.deepEqual(boards.boardSetupStart({ devices: testCase.devices, ...testCase.session }), testCase.expected);
  });
}

test("the cap message names the cap and the way out", () => {
  assert.match(boards.BOARD_CAP_MESSAGE, /up to 5 boards/);
  assert.match(boards.BOARD_CAP_MESSAGE, /Remove a board/);
});

test("two to four boards: a page each, then the add page, with dots", () => {
  for (const ids of [[A, B], [A, B, C, "d"]]) {
    const pages = boards.buildHomePages(ids);
    assert.deepEqual(pages.map((page) => page.key), [...ids, boards.ADD_BOARD_PAGE_KEY]);
    assert.equal(boards.showsHomePageDots(pages), true);
  }
});

test("at the cap there is no add page", () => {
  const ids = [A, B, C, "d", "e"];
  const pages = boards.buildHomePages(ids);
  assert.deepEqual(pages.map((page) => page.kind), ["board", "board", "board", "board", "board"]);
});

test("a board whose setup isn't finished: the last page says so, whatever else is there", () => {
  assert.deepEqual(boards.buildHomePages([], true), [], "without a board or habit the empty state says it");
  for (const ids of [[A], [A, B], [A, B, C, "d", "e"]]) {
    const pages = boards.buildHomePages(ids, true);
    assert.deepEqual(pages.at(-1), { finishes: true, key: boards.ADD_BOARD_PAGE_KEY, kind: "add" });
    assert.equal(pages.length, ids.length + 1);
    assert.equal(boards.showsHomePageDots(pages), true);
    assert.equal(boards.homePageIndicatorValue(pages, ids.length), "Finish your setup");
    assert.equal(boards.homePageIndex(pages, boards.ADD_BOARD_PAGE_KEY, A), ids.length);
    assert.equal(boards.dockActionDeviceId(pages.at(-1)), null);
  }
});

// ---------------------------------------------------------------------------------------------
// Which page is shown, and the selected board
// ---------------------------------------------------------------------------------------------


const pageIndexCases = [
  { name: "the page settled on", ids: [A, B, C], visibleKey: B, active: C, expected: 1 },
  { name: "the add page settled on", ids: [A, B], visibleKey: "add-board", active: A, expected: 2 },
  { name: "the active board when nothing was settled on", ids: [A, B, C], visibleKey: null, active: C, expected: 2 },
  { name: "the active board when the settled board was removed", ids: [A, C], visibleKey: B, active: C, expected: 1 },
  { name: "the first page when neither is known", ids: [A, B], visibleKey: "gone", active: "gone-too", expected: 0 },
  { name: "the active board once the add page is gone at the cap", ids: [A, B, C, "d", "e"], visibleKey: "add-board", active: "e", expected: 4 },
];

for (const testCase of pageIndexCases) {
  test(`page on screen: ${testCase.name}`, () => {
    const pages = boards.buildHomePages(testCase.ids);
    assert.equal(boards.homePageIndex(pages, testCase.visibleKey, testCase.active), testCase.expected);
  });
}

test("settling on a board page selects it; the add page keeps the selection", () => {
  const pages = boards.buildHomePages([A, B]);
  assert.equal(boards.activeDeviceIdForSettledPage(pages[1], A), B);
  assert.equal(boards.activeDeviceIdForSettledPage(pages[2], B), B);
  assert.equal(boards.activeDeviceIdForSettledPage(undefined, A), A);
});

test("scroll offsets map to pages and page edges", () => {
  assert.equal(boards.homePageIndexAtOffset(0, 390, 3), 0);
  assert.equal(boards.homePageIndexAtOffset(194, 390, 3), 0);
  assert.equal(boards.homePageIndexAtOffset(196, 390, 3), 1);
  assert.equal(boards.homePageIndexAtOffset(5000, 390, 3), 2);
  assert.equal(boards.homePageIndexAtOffset(-40, 390, 3), 0);
  assert.equal(boards.homePageIndexAtOffset(100, 0, 3), 0);
  assert.equal(boards.isHomePageAligned(780, 390), true);
  assert.equal(boards.isHomePageAligned(781, 390), true);
  assert.equal(boards.isHomePageAligned(700, 390), false);
});

test("a removed active board: the selection moves to the first listed board", () => {
  const model = resolve({ fetched: [makeDevice({ id: A }), makeDevice({ id: C })], overlays: { activeDeviceId: B } });
  assert.equal(model.activeDevice.id, A);
  assert.deepEqual(model.activeDeviceIdCorrection, { deviceId: A });
});

test("a board being set up stays selected before the list has fetched it", () => {
  const model = resolve({
    fetched: [makeDevice({ id: A })],
    overlays: { activeDeviceId: B, onboardingDeviceId: B, onboardingSessionId: "session-1" },
  });
  // Shown: the existing board, until the new one is listed. Kept: the selection of the new one.
  assert.equal(model.activeDevice.id, A);
  assert.equal(model.activeDeviceIdCorrection, null);
  // The same as the account's first board, when nothing else is listed.
  const first = resolve({ fetched: [], overlays: { activeDeviceId: B, onboardingDeviceId: B, onboardingSessionId: "session-1" } });
  assert.equal(first.activeDevice, null);
  assert.equal(first.activeDeviceIdCorrection, null);
});

test("an added board that is listed becomes the selected page once selected", () => {
  const model = resolve({
    fetched: [makeDevice({ id: A, ownedSince: "2026-01-01T00:00:00Z" }), makeDevice({ id: B, ownedSince: "2026-04-01T00:00:00Z" })],
    overlays: { activeDeviceId: B },
  });
  assert.equal(model.activeDevice.id, B);
  const pages = boards.buildHomePages(model.devices.map((device) => device.id));
  assert.equal(boards.homePageIndex(pages, null, model.activeDevice.id), 1);
});

test("without a session, a selection that is not listed is still corrected", () => {
  const model = resolve({ fetched: [makeDevice({ id: A })], overlays: { activeDeviceId: B, onboardingDeviceId: B, onboardingSessionId: null } });
  assert.deepEqual(model.activeDeviceIdCorrection, { deviceId: A });
});

// ---------------------------------------------------------------------------------------------
// No cross-talk between boards
// ---------------------------------------------------------------------------------------------

test("a board named by a command is that board or nothing, never the active one", () => {
  const model = resolve({ fetched: [makeDevice({ id: A }), makeDevice({ id: B })], overlays: { activeDeviceId: B } });
  assert.equal(readModel.selectOwnedDevice(model, A, { fallbackToActive: false }).id, A);
  assert.equal(readModel.selectOwnedDevice(model, "gone", { fallbackToActive: false }), null);
  assert.equal(readModel.selectOwnedDevice(model, undefined, { fallbackToActive: false }).id, B);
  // The old behaviour stays available where a caller asks for it.
  assert.equal(readModel.selectOwnedDevice(model, "gone").id, B);
  assert.equal(readModel.displayOwnedDeviceById(model, makeOverlays(), "gone", { fallbackToActive: false }), null);
});

test("a board hidden while it is removed is not replaced by another board for a command", () => {
  const overlays = makeOverlays({ activeDeviceId: B, hiddenRemovingDeviceIds: { [A]: true } });
  const model = readModel.resolveOwnedDeviceReadModel({
    fetched: [makeDevice({ id: A }), makeDevice({ id: B })],
    loaded: true,
    mode: "cloud",
    now: NOW,
    overlays,
  });
  assert.equal(readModel.displayOwnedDeviceById(model, overlays, A, { fallbackToActive: false }), null);
});

test("a pending check-in on one board shows on that board only", () => {
  const overlays = makeOverlays({ activeDeviceId: B, todayToggleSessionByDevice: { [A]: session() } });
  const model = readModel.resolveOwnedDeviceReadModel({
    fetched: [makeDevice({ id: A }), makeDevice({ id: B })],
    loaded: true,
    mode: "cloud",
    now: NOW,
    overlays,
  });

  const onA = readModel.displayOwnedDeviceById(model, overlays, A, { fallbackToActive: false });
  const onB = readModel.displayOwnedDeviceById(model, overlays, B, { fallbackToActive: false });
  assert.equal(onA.device.days[0][1], true, "board A shows its pending check-in");
  assert.equal(onB.device.days[0][1], false, "board B is untouched");
  assert.equal(onB.device, model.devices.find((device) => device.id === B));
});

test("a pending check-in for a board that left the list is cleaned up, the others kept", () => {
  const model = resolve({
    fetched: [makeDevice({ id: B })],
    overlays: { activeDeviceId: B, todayToggleSessionByDevice: { [A]: session(), [B]: session() } },
  });
  assert.deepEqual(model.stale.todayToggleSessions, [A]);
});

// ---------------------------------------------------------------------------------------------
// Demo mode
// ---------------------------------------------------------------------------------------------

test("demo mode shows one board unless asked for more", () => {
  assert.equal(mockData.resolveDemoBoardCount({}), 1);
  assert.equal(mockData.resolveDemoBoardCount({ env: "3" }), 3);
  assert.equal(mockData.resolveDemoBoardCount({ env: "3", search: "?demoBoards=2" }), 2);
  assert.equal(mockData.resolveDemoBoardCount({ search: "?x=1&demoBoards=9" }), 5);
  assert.equal(mockData.resolveDemoBoardCount({ env: "0" }), 0);
  assert.deepEqual(mockData.demoDevicesForCount(0), []);
  assert.equal(mockData.resolveDemoBoardCount({ env: "many" }), 1);
});

test("the demo boards: the first is the classic sample, each has its own id, all are in claim order", () => {
  assert.equal(mockData.initialDevices.length, 1);
  const [first] = mockData.demoDevicesForCount(1, new Date(2026, 11, 13, 9)); // a Sunday
  assert.equal(mockData.initialDevices[0].id, first.id);
  assert.equal(first.id, "studio-01");
  assert.equal(first.name, "Morning Stretch");
  assert.equal(first.recordedDaysTotal, 53);
  assert.equal(first.successfulWeeksTotal, 16);

  const five = mockData.demoDevicesForCount(5);
  assert.equal(new Set(five.map((device) => device.id)).size, 5);
  assert.deepEqual(boards.orderOwnedDevices(five).map((device) => device.id), five.map((device) => device.id));
  assert.equal(mockData.demoDevicesForCount(12).length, 5);
});

test("the demo boards are in the week of the day they are opened, with today still open", () => {
  for (const [now, today, dayIndex] of [
    [new Date(2026, 11, 28, 0, 5), "2026-12-28", 0], // Monday, just after midnight
    [new Date(2026, 11, 24, 12), "2026-12-24", 3],
    [new Date(2027, 0, 3, 23, 55), "2027-01-03", 6], // Sunday, in a week of two years
  ]) {
    for (const device of mockData.demoDevicesForCount(5, now)) {
      assert.equal(device.logicalToday, today);
      assert.deepEqual(device.today, { weekIndex: 0, dayIndex });
      assert.equal(device.dateGrid[0][dayIndex], today);
      assert.equal(new Date(`${device.dateGrid[0][0]}T00:00:00Z`).getUTCDay(), 1);
      assert.ok(device.days[0].slice(dayIndex).every((done) => !done), "nothing on today or later");
    }
  }
});

test("home layout: the reviewer link and the dots end above the dock on every page", () => {
  // iPhone 17 Pro: 874 points tall, 62 top inset, dock 56 + inset 26.
  const screen = { windowHeight: 874, topInset: 62, spaceAboveTabs: 82 };
  const plain = boards.homePageMinHeight({ ...screen, reviewerPreview: false });
  // One board without the reviewer preview keeps the original 38-point reserve.
  assert.equal(plain, 874 - 62 - 82 - 38);

  const preview = boards.homePageMinHeight({ ...screen, reviewerPreview: true });
  assert.equal(plain - preview, boards.HOME_REVIEWER_LINK_HEIGHT);
  // Scroll content: 4 top padding, the page, the dots (20, in the gap above the dock) and the link,
  // then the dock's own space. It must fit in the screen below the top inset.
  for (const dots of [0, 20]) {
    const dockGap = dots ? 0 : 20;
    const content = 4 + preview + dots + boards.HOME_REVIEWER_LINK_HEIGHT + screen.spaceAboveTabs + dockGap;
    assert.ok(content <= screen.windowHeight - screen.topInset, `fits with ${dots ? "" : "no "}dots`);
  }

  // An offline page's recovery button comes out of its flexible space: no page is taller than the rest.
  assert.equal(boards.homeDesignMinHeight(preview, true) + boards.HOME_RECOVERY_BUTTON_HEIGHT, preview);
  assert.equal(boards.homeDesignMinHeight(preview, false), preview);
});

test("a board whose setup was never finished is offered to finish, unless it is leaving the account", async () => {
  const { findUnfinishedSetup } = boards;
  const done = { accountRemovalState: "active", id: "a", pendingOnboardingFinalization: false, pendingOnboardingSessionId: null };
  const unfinished = { accountRemovalState: "active", id: "b", pendingOnboardingFinalization: true, pendingOnboardingSessionId: "s" };
  assert.deepEqual(findUnfinishedSetup([done, unfinished]), { deviceId: "b", sessionId: "s" });
  assert.equal(findUnfinishedSetup([done]), null);
  assert.equal(findUnfinishedSetup([{ ...unfinished, accountRemovalState: "pending_device_reset" }]), null);
});

test("the person's own order comes first; other boards follow by claim date", () => {
  const input = [
    { boardId: "habit-a", id: "a", ownedSince: "2026-01-01T00:00:00Z" },
    { boardId: "habit-b", id: "b", ownedSince: "2026-02-01T00:00:00Z" },
    { boardId: null, id: "c", ownedSince: "2026-03-01T00:00:00Z" },
    { boardId: "habit-d", id: "d", ownedSince: "2026-04-01T00:00:00Z" },
  ];
  const ids = (order) => boards.orderOwnedDevices(input, order).map((device) => device.id);
  assert.deepEqual(ids([]), ["a", "b", "c", "d"]);
  assert.deepEqual(ids(["c", "habit-a"]), ["c", "a", "b", "d"]);
  // A board that is gone leaves no gap.
  assert.deepEqual(ids(["habit-gone", "habit-d"]), ["d", "a", "b", "c"]);
});

test("a habit that moves to a new board keeps its place in the order", () => {
  const order = ["habit-b", "habit-a"];
  const moved = [
    { boardId: "habit-a", id: "a", ownedSince: "2026-01-01T00:00:00Z" },
    { boardId: "habit-b", id: "new", ownedSince: "2026-06-01T00:00:00Z" },
  ];
  assert.deepEqual(boards.orderOwnedDevices(moved, order).map((device) => device.id), ["new", "a"]);
});

test("the read model lists the boards, and picks the first one, in the person's order", () => {
  const fetched = [
    makeDevice({ boardId: "habit-a", id: "a", ownedSince: "2026-01-01T00:00:00Z" }),
    makeDevice({ boardId: "habit-b", id: "b", ownedSince: "2026-02-01T00:00:00Z" }),
  ];
  const model = resolve({ fetched, overlays: { boardOrder: ["habit-b", "habit-a"] } });
  assert.deepEqual(model.devices.map((device) => device.id), ["b", "a"]);
  assert.equal(model.activeDevice.id, "b");
  // The board someone was looking at stays, wherever it stands.
  assert.equal(resolve({ fetched, overlays: { activeDeviceId: "a", boardOrder: ["habit-b", "habit-a"] } }).activeDevice.id, "a");
});

test("boards with the same habit name are told apart by their place on Home", () => {
  assert.deepEqual(boards.boardLabels([{ id: "a", name: "Read" }, { id: "b", name: "Run" }]), { a: "Read", b: "Run" });
  assert.deepEqual(boards.boardLabels([{ id: "a", name: "Read" }, { id: "b", name: "Run" }, { id: "c", name: "read " }]), {
    a: "Read (board 1)",
    b: "Run",
    c: "read (board 3)",
  });
});

test("a habit kept in the app alone does not count as a board", () => {
  const five = Array.from({ length: 5 }, (_, index) => ({ id: `b${index}` }));
  assert.equal(boards.ownedBoardCount(five), 5);
  assert.equal(boards.boardCountWithUnfinished([], null), 0);
  assert.equal(boards.boardCountWithUnfinished([], { deviceId: "a" }), 1);
  assert.equal(boards.boardCountWithUnfinished([{ id: "a" }], { deviceId: "a" }), 1, "listed while its setup is open");
  assert.equal(boards.boardCountWithUnfinished([{ id: "b" }], { deviceId: "a" }), 2);
  assert.equal(boards.ownedBoardCount([...five.slice(1), { id: "app", inApp: true }]), 4);
  const start = (devices) => boards.boardSetupStart({ devices, onboardingDeviceId: null, onboardingSessionId: null }).kind;
  assert.equal(start(five), "at_cap");
  assert.equal(start([...five.slice(1), { id: "app", inApp: true }]), "start_new");
});
