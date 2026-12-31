import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

let roundtrip;
let messages;
let historyView;
let cleanup = async () => undefined;

before(async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-command-roundtrip-"));
  cleanup = async () => rm(tempDir, { force: true, recursive: true });

  async function writeModule(filename, contents) {
    const outputPath = path.join(tempDir, filename);
    await writeFile(outputPath, contents, "utf8");
    return outputPath;
  }

  async function transpileIntoTemp(sourcePath, outputFile, replacements = []) {
    let source = await readFile(sourcePath, "utf8");
    for (const [from, to] of replacements) {
      source = source.replaceAll(from, to);
    }

    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    return writeModule(outputFile, transpiled.outputText);
  }

  await writeModule(
    "stub-board.mjs",
    "export function resolveHabitStartLocalDate(device) { return device.habitStartedOnLocal ?? null; }\n",
  );
  await writeModule("stub-runtime-board-projection.mjs", "export function startOfWeek(date) { return date; }\n");
  await transpileIntoTemp(path.resolve("types/addone.ts"), "types-addone.mjs");
  const historyViewPath = await transpileIntoTemp(path.resolve("lib/device-history-view.ts"), "device-history-view.mjs", [
    ["@/lib/board", "./stub-board.mjs"],
    ["@/lib/runtime-board-projection", "./stub-runtime-board-projection.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  const roundtripPath = await transpileIntoTemp(
    path.resolve("lib/device-command-roundtrip.ts"),
    "device-command-roundtrip.mjs",
    [
      ["@/lib/device-history-view", "./device-history-view.mjs"],
      ["@/types/addone", "./types-addone.mjs"],
    ],
  );

  const messagesPath = await transpileIntoTemp(path.resolve("lib/device-command-messages.ts"), "device-command-messages.mjs");

  messages = await import(pathToFileURL(messagesPath).href);
  historyView = await import(pathToFileURL(historyViewPath).href);
  roundtrip = await import(pathToFileURL(roundtripPath).href);
});

after(async () => {
  await cleanup();
});

const DEVICE_ID = "device-1";
const TODAY = "2026-04-07";
const CONFLICT = "Runtime revision conflict.";

function makeDevice(overrides = {}) {
  return {
    accountRemovalState: "active",
    boardId: "board-1",
    dailyMinimum: "Ten minutes",
    dateGrid: [[TODAY]],
    days: [[false]],
    habitStartedOnLocal: TODAY,
    historyEraStartedAt: "2026-04-07T00:00:00.000Z",
    id: DEVICE_ID,
    isLive: true,
    lastSeenAt: "seen-0",
    lastSnapshotAt: "snap-0",
    lastSyncAt: "sync-0",
    logicalToday: TODAY,
    name: "Badminton",
    needsSnapshotRefresh: false,
    recordedDaysTotal: 4,
    recoveryState: "ready",
    resetTime: "00:00",
    runtimeRevision: 10,
    successfulWeeksTotal: 1,
    syncState: "online",
    timezone: "UTC",
    today: { dayIndex: 0, weekIndex: 0 },
    weekStart: "monday",
    weekTargets: [5],
    weeklyTarget: 5,
    ...overrides,
  };
}

// Virtual time: `sleep` and `at` queue timers; `advance` and `settle` run them in order,
// draining every promise chain between two timers.
function createClock() {
  let now = 1_000_000;
  let sequence = 0;
  const timers = [];
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const popNext = (limit) => {
    timers.sort((left, right) => left.at - right.at || left.sequence - right.sequence);
    if (timers.length === 0 || timers[0].at > limit) {
      return null;
    }
    return timers.shift();
  };

  const clock = {
    at(delayMs, run) {
      timers.push({ at: now + delayMs, run, sequence: (sequence += 1) });
    },
    now: () => now,
    schedule(ms, run) {
      const timer = { at: now + ms, run, sequence: (sequence += 1) };
      timers.push(timer);
      return () => {
        const index = timers.indexOf(timer);
        if (index >= 0) {
          timers.splice(index, 1);
        }
      };
    },
    pendingTimers: () => timers.length,
    sleep: (ms) => new Promise((resolve) => clock.at(ms, resolve)),
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flush();
        const next = popNext(end);
        if (!next) {
          break;
        }
        now = Math.max(now, next.at);
        next.run();
      }
      now = end;
      await flush();
    },
    // Run timers until `promise` settles; returns its value and how long it took.
    async settle(promise) {
      const startedAt = now;
      let state = null;
      promise.then(
        (value) => (state = { value }),
        (error) => (state = { error }),
      );
      for (;;) {
        await flush();
        if (state) {
          break;
        }
        const next = popNext(Number.POSITIVE_INFINITY);
        assert.ok(next, "promise is still pending but no timers are left");
        now = Math.max(now, next.at);
        next.run();
      }
      if ("error" in state) {
        throw state.error;
      }
      return { elapsedMs: now - startedAt, value: state.value };
    },
  };

  return clock;
}

// An in-memory board + cloud. The board is the source of truth; `cloud` is the snapshot the
// app can read, which trails the board by `snapshotDelayMs` (or forever if snapshots are dropped).
function createWorld(options = {}) {
  const clock = createClock();
  const behaviour = {
    applyDelayMs: 40,
    commandRowDelayMs: 20,
    online: true,
    publishSnapshots: true,
    rejectEverythingWith: null,
    rejectRowAfterMs: null,
    rowFailsButApplies: null,
    respondToSnapshotRequests: true,
    snapshotDelayMs: 100,
    totalsLagMs: 0,
    ...options.behaviour,
  };
  const board = { done: false, name: "Badminton", recorded: 4, revision: 10, ...options.board };
  let cloud = makeDevice({
    days: [[board.done]],
    name: board.name,
    recordedDaysTotal: board.recorded,
    runtimeRevision: board.revision,
    ...options.cloud,
  });
  let snapshotSequence = 0;
  let commandSequence = 0;
  let idSequence = 0;
  const commands = new Map();
  const sends = [];
  const snapshotRequests = [];
  const events = [];
  const overlayState = { conflict: {}, connectivity: {}, mirror: {}, session: {} };
  const record = (event, detail) => events.push(detail === undefined ? event : `${event}:${detail}`);

  const publishSnapshot = (fields = {}) => {
    snapshotSequence += 1;
    cloud = {
      ...cloud,
      days: [[board.done]],
      lastSnapshotAt: `snap-${snapshotSequence}`,
      name: board.name,
      recordedDaysTotal: board.recorded,
      runtimeRevision: board.revision,
      ...fields,
    };
  };

  const queueCommand = (kind, { baseRevision, mutate }) => {
    commandSequence += 1;
    const id = `cmd-${commandSequence}`;
    commands.set(id, { last_error: null, status: "queued" });
    if (!behaviour.online) {
      return id;
    }
    if (behaviour.rejectRowAfterMs !== null) {
      clock.at(behaviour.rejectRowAfterMs, () => commands.set(id, { last_error: "Board busy.", status: "failed" }));
      return id;
    }

    clock.at(behaviour.applyDelayMs, () => {
      if (behaviour.rejectEverythingWith) {
        commands.set(id, { last_error: behaviour.rejectEverythingWith, status: "failed" });
        return;
      }
      if (baseRevision !== undefined && baseRevision !== board.revision) {
        commands.set(id, { last_error: CONFLICT, status: "failed" });
        return;
      }

      const staleTotal = board.recorded;
      mutate?.(board);
      if (kind !== "snapshot") {
        board.revision += 1;
      }
      if (behaviour.rowFailsButApplies) {
        commands.set(id, { last_error: behaviour.rowFailsButApplies, status: "failed" });
      } else {
        clock.at(behaviour.commandRowDelayMs, () => commands.set(id, { last_error: null, status: "applied" }));
      }
      if (kind === "snapshot" ? behaviour.respondToSnapshotRequests : behaviour.publishSnapshots) {
        clock.at(behaviour.snapshotDelayMs, () => {
          if (behaviour.totalsLagMs > 0) {
            publishSnapshot({ recordedDaysTotal: staleTotal });
            clock.at(behaviour.totalsLagMs, () => publishSnapshot());
          } else {
            publishSnapshot();
          }
        });
      }
    });
    return id;
  };

  const sendDayState = async ({ baseRevision, desiredState }) => {
    sends.push({ baseRevision, isDone: desiredState });
    if (behaviour.rpcError) {
      throw behaviour.rpcError;
    }
    if (behaviour.rpcErrorOnce) {
      const error = behaviour.rpcErrorOnce;
      behaviour.rpcErrorOnce = null;
      throw error;
    }
    const commandId = queueCommand("day", {
      baseRevision,
      mutate: (state) => {
        if (state.done !== desiredState) {
          state.recorded += desiredState ? 1 : -1;
        }
        state.done = desiredState;
      },
    });
    return { commandId };
  };

  const displayed = () =>
    historyView.applyTodayToggleSession(
      historyView.applyPendingMirrorState(cloud, overlayState.mirror[DEVICE_ID]),
      overlayState.session[DEVICE_ID],
    );

  const ports = {
    clock,
    commands: {
      fetchStatus: async (commandId) => {
        const command = commands.get(commandId);
        if (!command) {
          throw new Error("Failed to load command status.");
        }
        return command;
      },
      requestSnapshot: async (deviceId) => {
        snapshotRequests.push(deviceId);
        return { commandId: queueCommand("snapshot", {}) };
      },
    },
    devices: {
      displayed: () => displayed(),
      fetch: async () => cloud,
      invalidate: async () => undefined,
      peek: () => cloud,
      resolve: async () => cloud,
    },
    newId: () => `id-${(idSequence += 1)}`,
    overlay: {
      clearConflictRecovery: (deviceId) => {
        delete overlayState.conflict[deviceId];
      },
      clearConnectivityIssue: (deviceId) => {
        delete overlayState.connectivity[deviceId];
      },
      clearPendingMirror: (deviceId) => {
        record("mirror-clear");
        delete overlayState.mirror[deviceId];
      },
      clearToggleSession: (deviceId) => {
        record("session-clear");
        delete overlayState.session[deviceId];
      },
      markConflictRecovery: (deviceId, runtimeRevision) => {
        record("conflict-mark", runtimeRevision);
        overlayState.conflict[deviceId] = runtimeRevision ?? cloud.runtimeRevision;
      },
      markConnectivityIssue: (deviceId, phase) => {
        record("connectivity-mark");
        overlayState.connectivity[deviceId] = phase ?? "checking";
      },
      markToggleSessionAwaitingConfirmation: (deviceId) => {
        const session = overlayState.session[deviceId];
        if (session && session.phase === "applying") {
          overlayState.session[deviceId] = { ...session, phase: "awaiting_confirmation" };
        }
      },
      markToggleSessionConfirmed: (deviceId, confirmedAt) => {
        const session = overlayState.session[deviceId];
        if (session) {
          record("session-confirmed", session.desiredState);
          overlayState.session[deviceId] = { ...session, confirmedAt, phase: "confirmed" };
        }
      },
      setPendingMirror: (deviceId, state) => {
        record("mirror-set");
        overlayState.mirror[deviceId] = state;
      },
      setToggleSession: (deviceId, session) => {
        record("session-set", `${session.phase}:${session.desiredState}`);
        overlayState.session[deviceId] = session;
      },
    },
  };

  const lanes = options.lanes ?? roundtrip.createDeviceCommandLanes({ schedule: clock.schedule });
  const runner = roundtrip.createDeviceCommandRunner(ports, lanes);
  const confirmedToggles = [];
  const toggle = (overrides = {}) =>
    runner.toggleToday({
      deviceId: DEVICE_ID,
      onConfirmed: (confirmed) => confirmedToggles.push(confirmed),
      send: sendDayState,
      ...overrides,
    });

  return {
    behaviour,
    board,
    clock,
    lanes,
    sendDayState,
    cloud: () => cloud,
    commands,
    confirmedToggles,
    events,
    overlayState,
    ports,
    publishSnapshot,
    queueCommand,
    runner,
    sends,
    session: () => overlayState.session[DEVICE_ID],
    snapshotRequests,
    toggle,
  };
}

// What `useDeviceActions` did before this module existed: no queue, and nothing stopping one
// toggle's leftover work from clearing another toggle's session.
const legacyUnserializedLanes = {
  isCurrent: () => true,
  pendingIntents: new Map(),
  run: (_key, task, hooks) => task(0).finally(() => hooks?.onRelease?.()),
};

// A rename-style command through `run`, the shape settings / history / restore commands use.
function renameCommand(world, name, plan = {}) {
  return {
    plan: () => ({
      confirm: { matches: (device) => device.name === name, ...plan.confirm },
      mirror: plan.mirror,
      retryOnConflict: plan.retryOnConflict,
      send: async ({ baseRevision }) => {
        world.sends.push({ baseRevision, name });
        if (world.behaviour.rpcError) {
          throw world.behaviour.rpcError;
        }
        if (world.behaviour.rpcErrorOnce) {
          const error = world.behaviour.rpcErrorOnce;
          world.behaviour.rpcErrorOnce = null;
          throw error;
        }
        const commandId = world.queueCommand("rename", {
          baseRevision,
          mutate: (state) => {
            state.name = name;
          },
        });
        return { commandId, receipt: { queued: commandId } };
      },
    }),
    target: { deviceId: DEVICE_ID, requireLive: true, ...plan.target },
  };
}

test("toggle: confirmed by the cloud snapshot, then the session clears once totals settle", async () => {
  const world = createWorld();
  const { elapsedMs, value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.confirmedBy, "snapshot");
  assert.equal(outcome.attempts, 1);
  assert.equal(outcome.desiredState, true);
  assert.ok(elapsedMs < 1_000, `confirmed in ${elapsedMs}ms`);
  assert.deepEqual(world.sends, [{ baseRevision: 10, isDone: true }]);
  assert.deepEqual(world.confirmedToggles, [{ desiredState: true, deviceId: DEVICE_ID, localDate: TODAY }]);
  assert.deepEqual(world.events, ["session-set:applying:true", "session-confirmed:true", "session-clear"]);
  assert.equal(world.session(), undefined, "session cleared as soon as the board's totals matched");
  assert.equal(world.board.done, true);
  assert.deepEqual(world.overlayState.connectivity, {});
});

test("toggle: optimistic session stays until the board's totals match, and is dropped after the settle timeout otherwise", async () => {
  const lagging = createWorld({ behaviour: { totalsLagMs: 2_000 } });
  await lagging.clock.settle(lagging.toggle());
  await lagging.clock.advance(1_500);
  assert.equal(lagging.cloud().days[0][0], true, "day state is confirmed");
  assert.equal(lagging.cloud().recordedDaysTotal, 4, "board totals have not caught up yet");
  assert.equal(lagging.session().phase, "confirmed", "session still overlays the optimistic totals");
  await lagging.clock.advance(1_000);
  assert.equal(lagging.cloud().recordedDaysTotal, 5);
  assert.equal(lagging.session(), undefined, "cleared as soon as totals match");

  const never = createWorld({ behaviour: { totalsLagMs: 60_000 } });
  await never.clock.settle(never.toggle());
  await never.clock.advance(4_000);
  assert.equal(never.session().phase, "confirmed");
  await never.clock.advance(2_000);
  assert.equal(never.session(), undefined, "settle timeout falls back to the board's own totals");
  assert.deepEqual(never.overlayState.connectivity, {}, "a slow settle is not a connectivity issue");
});

test("toggle: confirmed by the command row alone when the snapshot never arrives", async () => {
  const world = createWorld({ behaviour: { publishSnapshots: false, respondToSnapshotRequests: false } });
  const { elapsedMs, value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.confirmedBy, "command");
  // 5s snapshot wait + 8s refresh fallback + 5s second snapshot wait; the command row was already applied.
  assert.ok(elapsedMs >= 18_000 && elapsedMs < 19_000, `resolved after ${elapsedMs}ms`);
  assert.equal(world.session().phase, "awaiting_confirmation");
  assert.deepEqual(world.snapshotRequests, [DEVICE_ID]);
  assert.deepEqual(world.confirmedToggles, [], "not announced until the snapshot confirms");

  await world.clock.advance(16_000);
  assert.equal(world.session(), undefined, "background wait gave up and dropped the session");
  assert.equal(world.overlayState.connectivity[DEVICE_ID], "checking");
});

test("toggle: command row first, snapshot arrives late and completes the confirmation in the background", async () => {
  const world = createWorld({ behaviour: { publishSnapshots: false, respondToSnapshotRequests: false } });
  const { value: outcome } = await world.clock.settle(world.toggle());
  assert.equal(outcome.confirmedBy, "command");

  world.clock.at(3_000, () => world.publishSnapshot());
  await world.clock.advance(3_500);
  assert.deepEqual(world.confirmedToggles, [{ desiredState: true, deviceId: DEVICE_ID, localDate: TODAY }]);
  assert.equal(world.session(), undefined);
  assert.deepEqual(world.overlayState.connectivity, {}, "late confirmation clears the connectivity mark");
});

test("toggle: board never answers -> typed 'unconfirmed', session reverts, connectivity is marked", async () => {
  const world = createWorld({ behaviour: { online: false } });
  const { elapsedMs, value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "unconfirmed");
  assert.equal(outcome.phase, "command");
  assert.equal(outcome.attempts, 1);
  // 5s wait + 1.2s command grace + 8s refresh fallback + 5s wait = 19.2s (the 15s command wait ended earlier).
  assert.ok(elapsedMs >= 19_200 && elapsedMs < 20_000, `gave up after ${elapsedMs}ms`);
  assert.deepEqual(world.sends, [{ baseRevision: 10, isDone: true }], "a timeout is not retried");
  assert.equal(world.overlayState.connectivity[DEVICE_ID], "checking");
  assert.ok(world.events.includes("session-set:reverting:true"));
  assert.equal(world.session(), undefined);
  assert.equal(world.board.done, false);
});

test("toggle: revision conflict, then one retry with the refreshed revision succeeds", async () => {
  // The board moved to revision 11 (button press) but the cloud still shows revision 10.
  const world = createWorld({ board: { revision: 11 }, cloud: { runtimeRevision: 10 } });
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(world.sends, [
    { baseRevision: 10, isDone: true },
    { baseRevision: 11, isDone: true },
  ]);
  assert.deepEqual(world.snapshotRequests, [DEVICE_ID], "the retry refreshed the snapshot first");
  assert.equal(world.board.done, true);
  assert.deepEqual(world.overlayState.conflict, {}, "conflict mark cleared after the retry confirmed");
});

test("toggle: while a refused try is sent again, the day stays as it was tapped", async () => {
  const world = createWorld({ board: { done: true, revision: 11 }, cloud: { days: [[true]], runtimeRevision: 10 } });
  const { requestSnapshot } = world.ports.commands;
  const shown = [];
  world.ports.commands.requestSnapshot = (...args) => {
    shown.push(world.ports.devices.displayed().days[0][0]);
    return requestSnapshot(...args);
  };
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(shown, [false], "an Undo doesn't show the day as done again in between");
  assert.equal(world.board.done, false);
});

for (const [name, breaks] of [
  ["fails", async () => { throw new Error("Network request failed"); }],
  ["never answers", () => new Promise(() => {})],
]) {
  for (const read of ["requestSnapshot", "resolve", "invalidate"]) {
    test(`toggle: a refused try whose refresh ${name} (${read}) doesn't leave the tapped day on screen`, async () => {
      const world = createWorld({ board: { done: true, revision: 11 }, cloud: { days: [[true]], runtimeRevision: 10 } });
      const from = read === "requestSnapshot" ? world.ports.commands : world.ports.devices;
      const original = from[read];
      // Only what comes after the refusal breaks.
      from[read] = (...args) => (world.sends.length > 0 ? breaks() : original(...args));
      void world.toggle();
      await world.clock.advance(10 * 60_000);

      assert.equal(world.session(), undefined);
    });
  }
}

for (const [name, breaks] of [
  ["the board goes silent", ({ behaviour }) => (behaviour.online = false)],
  ["the store throws", ({ ports }) => (ports.overlay.clearConnectivityIssue = () => { throw new Error("store exploded"); })],
]) {
  test(`toggle: a refused Undo after which ${name} ends with what the board has`, async () => {
    const world = createWorld({ board: { done: true, revision: 11 }, cloud: { days: [[true]], runtimeRevision: 10 } });
    const { requestSnapshot } = world.ports.commands;
    world.ports.commands.requestSnapshot = (...args) => (breaks(world), requestSnapshot(...args));
    const { value: outcome } = await world.clock.settle(world.toggle());
    await world.clock.advance(60_000);

    assert.notEqual(outcome.status, "confirmed");
    assert.equal(world.session(), undefined);
    assert.equal(world.board.done, true);
    assert.equal(world.ports.devices.displayed().days[0][0], true);
  });
}

test("toggle: conflict twice surfaces a typed conflict and marks the device for recovery", async () => {
  const world = createWorld({ behaviour: { rejectEverythingWith: CONFLICT } });
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "conflict");
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(outcome.failure, { code: "command_rejected", detail: CONFLICT, seenBy: "snapshot" });
  assert.equal(world.sends.length, 2, "exactly one retry");
  assert.equal(world.overlayState.conflict[DEVICE_ID], 10);
  assert.equal(world.session(), undefined);
});

test("toggle: a rejected RPC returns the original error as the cause and reverts the session", async () => {
  const rpcError = new Error("Failed to request day state update.");
  const world = createWorld({ behaviour: { rpcError } });
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "failed");
  assert.equal(outcome.failure.code, "request_failed");
  assert.equal(outcome.failure.cause, rpcError);
  assert.equal(world.session(), undefined);
});

test("toggle: offline device fails with a code before anything is sent", async () => {
  const world = createWorld({ cloud: { isLive: false } });
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "failed");
  assert.deepEqual(outcome.failure, { code: "device_offline" });
  assert.deepEqual(world.sends, []);
});

// The old hook had a second variant of this race: two taps issued from the same render both read
// the render-time device, both wanted "done", and the second "succeeded" off the first one's
// snapshot, so a double tap ended up done. It cannot be reproduced against this module any more,
// because intent is now captured per tap (see "each tap carries its own intent" below).
test("two rapid toggles, LEGACY behaviour (no serialization): shared base revision and a clobbered session", async () => {
  const world = createWorld({ lanes: legacyUnserializedLanes });

  const first = world.toggle();
  const second = world.toggle();
  // The first toggle confirms and its totals settle while the second is still in flight.
  await world.clock.advance(1_000);

  assert.deepEqual(world.sends, [
    { baseRevision: 10, isDone: true },
    { baseRevision: 10, isDone: false }, // sent against a revision the first toggle is about to consume
  ]);
  assert.equal(
    world.session(),
    undefined,
    "BUG: the first toggle's background settle cleared the session the second toggle is still using",
  );
  assert.equal(world.ports.devices.displayed().days[0][0], true, "BUG: UI shows 'done' while an undo is in flight");

  const outcomes = (await world.clock.settle(Promise.all([first, second]))).value;
  assert.equal(outcomes[1].attempts, 2, "the second toggle only lands after a conflict and a retry");
});

test("two rapid toggles are serialized per device: no shared base revision, no conflict, second tap wins", async () => {
  const world = createWorld();

  const first = world.toggle();
  const second = world.toggle();
  await world.clock.advance(60);
  assert.deepEqual(world.sends, [{ baseRevision: 10, isDone: true }], "the second toggle waits for the first");

  const [firstOutcome, secondOutcome] = (await world.clock.settle(Promise.all([first, second]))).value;
  assert.equal(firstOutcome.status, "confirmed");
  assert.equal(firstOutcome.desiredState, true);
  assert.equal(secondOutcome.status, "confirmed");
  assert.equal(secondOutcome.desiredState, false);
  assert.equal(secondOutcome.attempts, 1);
  assert.deepEqual(world.sends, [
    { baseRevision: 10, isDone: true },
    { baseRevision: 11, isDone: false },
  ]);
  assert.ok(!world.events.some((event) => event.startsWith("conflict-mark")));
  assert.equal(world.board.done, false);

  await world.clock.advance(6_000);
  assert.equal(world.session(), undefined);
  assert.equal(world.cloud().recordedDaysTotal, 4);
});

test("serialized toggles: the first toggle's background settle cannot clear the second toggle's session", async () => {
  // Totals lag, so the first toggle is still settling in the background when the second starts.
  const world = createWorld({ behaviour: { totalsLagMs: 400 } });

  const first = world.toggle();
  const second = world.toggle();
  await world.clock.advance(10);
  // The second command will be slow to reach the board, so the first toggle's totals settle while it is in flight.
  world.behaviour.applyDelayMs = 3_000;
  await world.clock.settle(first);
  await world.clock.advance(1_000);

  assert.equal(world.cloud().recordedDaysTotal, 5, "the first toggle's totals have settled");
  assert.equal(world.sends.length, 2);
  assert.ok(world.session(), "second toggle's session survives the first toggle's settle");
  assert.equal(world.session().desiredState, false);
  assert.equal(world.ports.devices.displayed().days[0][0], false, "UI keeps showing the undo that is in flight");

  await world.clock.settle(second);
  await world.clock.advance(6_000);
  assert.equal(world.session(), undefined);
  assert.equal(world.board.done, false);
});

test("a failed toggle does not block the next one; the queued tap still means what the user meant", async () => {
  // Tap, tap: "done", then "not done". The first one fails at the RPC.
  const world = createWorld({ behaviour: { rpcErrorOnce: new Error("Network request failed") } });
  const first = world.toggle();
  const second = world.toggle();

  const outcomes = (await world.clock.settle(Promise.all([first, second]))).value;
  assert.equal(outcomes[0].status, "failed");
  assert.equal(outcomes[1].status, "confirmed");
  assert.equal(outcomes[1].desiredState, false, "the second tap meant 'not done', whatever happened to the first");
  assert.equal(world.board.done, false);
  assert.deepEqual(world.sends, [
    { baseRevision: 10, isDone: true },
    { baseRevision: 10, isDone: false },
  ]);
  assert.deepEqual(world.events.slice(0, 4), [
    "session-set:applying:true",
    "session-set:reverting:true",
    "session-clear",
    "session-set:applying:false",
  ]);
});

test("each tap carries its own intent: three rapid taps end up done, sent in order", async () => {
  const world = createWorld();
  const outcomes = (await world.clock.settle(Promise.all([world.toggle(), world.toggle(), world.toggle()]))).value;

  assert.deepEqual(
    outcomes.map((outcome) => outcome.desiredState),
    [true, false, true],
  );
  assert.deepEqual(world.sends, [
    { baseRevision: 10, isDone: true },
    { baseRevision: 11, isDone: false },
    { baseRevision: 12, isDone: true },
  ]);
  assert.equal(world.board.done, true);

  // Once the lane is idle, intent comes from what is on screen again.
  await world.clock.advance(6_000);
  const next = (await world.clock.settle(world.toggle())).value;
  assert.equal(next.desiredState, false);
});

test("three taps through three runners that share the lanes (three hook instances) still mean done, not done, done", async () => {
  const world = createWorld();
  const tapThroughNewRunner = () =>
    roundtrip
      .createDeviceCommandRunner(world.ports, world.lanes)
      .toggleToday({ deviceId: DEVICE_ID, send: world.sendDayState });

  const outcomes = (
    await world.clock.settle(Promise.all([tapThroughNewRunner(), tapThroughNewRunner(), tapThroughNewRunner()]))
  ).value;
  assert.deepEqual(
    outcomes.map((outcome) => outcome.desiredState),
    [true, false, true],
  );
  assert.deepEqual(world.sends, [
    { baseRevision: 10, isDone: true },
    { baseRevision: 11, isDone: false },
    { baseRevision: 12, isDone: true },
  ]);
  assert.equal(world.lanes.pendingIntents.size, 0, "intents are released with the lane");
});

test("toggle: a conflict retry re-sends the SAME intent, even though the board's state changed underneath", async () => {
  // The user pressed the board button (done, revision 11). The cloud still shows not-done at
  // revision 10, and the user taps in the app meaning "done".
  const world = createWorld({ board: { done: true, recorded: 5, revision: 11 }, cloud: { days: [[false]], recordedDaysTotal: 4, runtimeRevision: 10 } });
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.desiredState, true);
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(world.sends, [
    { baseRevision: 10, isDone: true },
    { baseRevision: 11, isDone: true },
  ]);
  assert.equal(world.board.done, true, "the tap meant 'done'; it must not undo the button press");
});

test("toggle: a conflict reported by the RPC itself is retried once with the same intent", async () => {
  const world = createWorld({ behaviour: { rpcErrorOnce: new Error("Runtime revision conflict.") } });
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(world.sends.map((send) => send.isDone), [true, true]);
  assert.deepEqual(world.snapshotRequests, [DEVICE_ID]);
  assert.deepEqual(world.overlayState.conflict, {});
});

test("toggle: the board's day changed since the tap -> 'board_date_changed', nothing sent, no retry", async () => {
  const world = createWorld();
  let resolves = 0;
  world.ports.devices.resolve = async () => {
    resolves += 1;
    return { ...world.cloud(), dateGrid: [["2026-04-08"]], logicalToday: "2026-04-08" };
  };
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "failed");
  assert.deepEqual(outcome.failure, { code: "board_date_changed" });
  assert.equal(outcome.attempts, 0);
  assert.equal(resolves, 1);
  assert.deepEqual(world.sends, []);
  assert.deepEqual(world.events, ["session-set:applying:true", "session-set:reverting:true", "session-clear"]);
});

for (const [name, code, moved] of [
  ["midnight passes", "board_date_changed", { dateGrid: [["2026-04-08"]], logicalToday: "2026-04-08" }],
  ["another phone starts a new habit", "habit_changed", { historyEraStartedAt: "2026-04-07T09:00:00.000Z" }],
]) {
  test(`toggle: ${name} between a refused try and the retry -> '${code}', the new one is left alone`, async () => {
    const world = createWorld({ board: { revision: 14 }, cloud: { runtimeRevision: 11 } });
    const { requestSnapshot } = world.ports.commands;
    let hasMovedOn = false;
    // The screen and the board move on together, while the app catches up after the conflict.
    world.ports.commands.requestSnapshot = (...args) => {
      hasMovedOn = true;
      return requestSnapshot(...args);
    };
    for (const read of ["displayed", "peek"]) {
      const original = world.ports.devices[read];
      world.ports.devices[read] = (...args) => (hasMovedOn ? { ...original(...args), ...moved } : original(...args));
    }
    const { resolve } = world.ports.devices;
    world.ports.devices.resolve = async (...args) => ({ ...(await resolve(...args)), ...(hasMovedOn ? moved : {}) });
    const { value: outcome } = await world.clock.settle(world.toggle());

    assert.equal(outcome.status, "failed");
    assert.deepEqual(outcome.failure, { code });
    assert.deepEqual(world.sends.map((sent) => sent.baseRevision), [11]);
    assert.equal(world.session(), undefined);
  });
}

test("toggle: a tap that waited behind another one over midnight isn't sent for the new day", async () => {
  const world = createWorld();
  const first = world.toggle();
  const second = world.toggle();
  await world.clock.advance(10); // The first one is on its way to the board.
  const { displayed, resolve } = world.ports.devices;
  const nextDay = { dateGrid: [["2026-04-08"]], logicalToday: "2026-04-08" };
  world.ports.devices.displayed = (...args) => ({ ...displayed(...args), ...nextDay });
  world.ports.devices.resolve = async (...args) => ({ ...(await resolve(...args)), ...nextDay });
  await world.clock.settle(first);
  const { value: outcome } = await world.clock.settle(second);

  assert.deepEqual(outcome.failure, { code: "board_date_changed" });
  assert.equal(world.sends.length, 1);
});

test("toggle: a board shown from the last time got a new habit meanwhile -> 'habit_changed', nothing sent", async () => {
  const world = createWorld();
  const { resolve } = world.ports.devices;
  world.ports.devices.recent = () => null;
  world.ports.devices.resolve = async (...args) => ({ ...(await resolve(...args)), historyEraStartedAt: "2026-04-07T09:00:00.000Z" });
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.deepEqual(outcome.failure, { code: "habit_changed" });
  assert.deepEqual(world.sends, []);
  assert.equal(world.session(), undefined);
});

test("toggle: command row rejected inside the 1.2s grace window surfaces the board's reason", async () => {
  const world = createWorld({ behaviour: { rejectRowAfterMs: 5_500 } });
  const { elapsedMs, value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "failed");
  assert.deepEqual(outcome.failure, { code: "command_rejected", detail: "Board busy.", seenBy: "command" });
  assert.ok(elapsedMs >= 5_500 && elapsedMs < 6_200, `failed after ${elapsedMs}ms`);
  assert.deepEqual(world.snapshotRequests, [], "no refresh fallback once the command is known to have failed");
  assert.equal(world.session(), undefined);
});

test("toggle: stale projection and the refresh fails -> 'unconfirmed' in the refresh phase, nothing sent", async () => {
  const world = createWorld({ behaviour: { online: false }, cloud: { needsSnapshotRefresh: true } });
  const { elapsedMs, value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "unconfirmed");
  assert.equal(outcome.phase, "snapshot_refresh");
  assert.equal(outcome.attempts, 0);
  assert.ok(elapsedMs >= 12_000 && elapsedMs < 12_200);
  assert.deepEqual(world.sends, []);
  assert.equal(world.session(), undefined);
});

test("toggle: a throwing confirmation listener (analytics) does not fail the toggle or strand the session", async () => {
  const world = createWorld();
  const { value: outcome } = await world.clock.settle(
    world.toggle({
      onConfirmed: () => {
        throw new Error("analytics exploded");
      },
    }),
  );

  assert.equal(outcome.status, "confirmed");
  await world.clock.advance(200);
  assert.equal(world.session(), undefined);
});

test("toggle: an adapter that throws mid-flight reverts and clears the session instead of rejecting", async () => {
  const world = createWorld();
  const boom = new Error("store exploded");
  world.ports.overlay.clearConnectivityIssue = () => {
    throw boom;
  };
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "failed");
  assert.equal(outcome.failure.cause, boom);
  assert.ok(world.events.includes("session-set:reverting:true"));
  assert.equal(world.session(), undefined, "the home button is not left locked");
});

test("toggle: a throwing device read before the session is set resolves as a typed failure", async () => {
  const world = createWorld();
  const boom = new Error("render exploded");
  let calls = 0;
  const displayed = world.ports.devices.displayed;
  world.ports.devices.displayed = () => {
    calls += 1;
    if (calls === 2) {
      throw boom;
    }
    return displayed();
  };
  const { value: outcome } = await world.clock.settle(world.toggle());
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.failure.cause, boom);
  assert.deepEqual(world.events, []);
});

test("a toggle that never settles is abandoned at the lane deadline and cannot corrupt the next one", async () => {
  const world = createWorld();
  const resolve = world.ports.devices.resolve;
  let releaseHung;
  let hangNext = true;
  world.ports.devices.resolve = (...args) => {
    if (hangNext) {
      hangNext = false;
      return new Promise((release) => {
        releaseHung = () => release(world.cloud());
      });
    }
    return resolve(...args);
  };

  const first = world.toggle();
  const second = world.toggle();
  await world.clock.advance(89_000);
  assert.deepEqual(world.sends, [], "the lane is still held by the hung toggle");

  const { value: secondOutcome } = await world.clock.settle(second);
  assert.equal(secondOutcome.status, "confirmed");
  assert.equal(secondOutcome.desiredState, false);
  await world.clock.advance(6_000);
  const eventsBefore = [...world.events];

  // The hung call finally returns. The abandoned toggle must neither send nor touch the session.
  releaseHung();
  const { value: firstOutcome } = await world.clock.settle(first);
  assert.equal(firstOutcome.status, "failed");
  assert.deepEqual(firstOutcome.failure, { code: "superseded" });
  assert.deepEqual(world.sends, [{ baseRevision: 10, isDone: false }]);
  await world.clock.advance(1_000);
  assert.deepEqual(world.events, eventsBefore);
});

test("toggle: a recent answer is sent on at once, without reading the boards first", async () => {
  const world = createWorld();
  const order = [];
  const { resolve } = world.ports.devices;
  world.ports.devices.recent = () => world.ports.devices.peek(DEVICE_ID);
  world.ports.devices.resolve = (...args) => {
    order.push("read");
    return resolve(...args);
  };
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.equal(world.sends.length, 1);
  assert.deepEqual(order, []);
});

test("toggle: a recent answer that turns out old is refused by the board, read again and sent once more", async () => {
  const world = createWorld({ board: { revision: 14 } });
  const old = { ...world.ports.devices.peek(DEVICE_ID), runtimeRevision: 11 };
  world.ports.devices.recent = () => old;
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(world.sends.map((sent) => sent.baseRevision), [11, 14]);
});

test("toggle: a board that isn't live by the recent answer is read before anything is sent", async () => {
  const world = createWorld({ cloud: { isLive: false } });
  world.ports.devices.recent = () => null;
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.failure.code, "device_offline");
  assert.equal(world.sends.length, 0);
});

test("toggle: a stale projection asks the board for a fresh snapshot before sending", async () => {
  const world = createWorld();
  // The projection is stale until a new snapshot lands.
  world.ports.devices.resolve = async () => ({
    ...world.cloud(),
    needsSnapshotRefresh: world.cloud().lastSnapshotAt === "snap-0",
  });
  const { value: outcome } = await world.clock.settle(world.toggle());

  assert.equal(outcome.status, "confirmed");
  assert.deepEqual(world.snapshotRequests, [DEVICE_ID]);
  assert.deepEqual(world.sends, [{ baseRevision: 10, isDone: true }]);
});

test("run: confirmed by snapshot clears the mirror and the connectivity / conflict marks", async () => {
  const world = createWorld();
  world.overlayState.connectivity[DEVICE_ID] = "checking";
  world.overlayState.conflict[DEVICE_ID] = 9;

  const { value: outcome } = await world.clock.settle(
    world.runner.run(renameCommand(world, "Chess", { mirror: { state: { name: "Chess" } } })),
  );

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.confirmedBy, "snapshot");
  assert.equal(outcome.fallbackFrom, null);
  assert.equal(outcome.device.name, "Chess");
  assert.deepEqual(outcome.receipt, { queued: "cmd-1" });
  assert.deepEqual(world.events, ["mirror-clear", "mirror-set", "mirror-clear"]);
  assert.deepEqual(world.overlayState.connectivity, {});
  assert.deepEqual(world.overlayState.conflict, {});
});

test("run: `unless_recent` sends on a recent answer, and reads the boards when there is none", async () => {
  for (const hasRecent of [true, false]) {
    const world = createWorld();
    const reads = [];
    const { resolve } = world.ports.devices;
    world.ports.devices.recent = () => (hasRecent ? world.ports.devices.peek(DEVICE_ID) : null);
    world.ports.devices.resolve = (id, options) => {
      reads.push(options);
      return resolve(id, options);
    };
    const command = renameCommand(world, "Chess");
    const { value: outcome } = await world.clock.settle(
      world.runner.run({ ...command, target: { ...command.target, fresh: "unless_recent" } }),
    );

    assert.equal(outcome.status, "confirmed");
    assert.deepEqual(reads, hasRecent ? [] : [{ fresh: true }]);
  }
});

test("run: snapshot-only commands ignore an applied command row and time out as 'unconfirmed'", async () => {
  const world = createWorld({ behaviour: { publishSnapshots: false } });
  const { elapsedMs, value: outcome } = await world.clock.settle(
    world.runner.run(renameCommand(world, "Chess", { mirror: { state: { name: "Chess" } } })),
  );

  assert.equal(outcome.status, "unconfirmed");
  assert.ok(elapsedMs >= 12_000 && elapsedMs < 12_200);
  assert.equal(world.overlayState.connectivity[DEVICE_ID], "checking");
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined, "a timeout drops the pending mirror");
});

test("run: two-signal command confirmed by the command row; mirror shows from then and a snapshot catch-up is requested", async () => {
  const world = createWorld({ behaviour: { publishSnapshots: false, respondToSnapshotRequests: false } });
  const { elapsedMs, value: outcome } = await world.clock.settle(
    world.runner.run(
      renameCommand(world, "Chess", {
        confirm: { signals: "snapshot_or_command" },
        mirror: { showFrom: "command_confirmed", state: { name: "Chess" } },
      }),
    ),
  );

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.confirmedBy, "command");
  assert.ok(elapsedMs < 500);
  assert.deepEqual(world.overlayState.mirror[DEVICE_ID], { madeOnRevision: 10, name: "Chess" });
  assert.deepEqual(world.snapshotRequests, []);

  await world.clock.advance(12_500);
  assert.deepEqual(world.snapshotRequests, [DEVICE_ID], "asked the board to publish once the snapshot wait gave up");
  assert.deepEqual(world.overlayState.mirror[DEVICE_ID], { madeOnRevision: 10, name: "Chess" }, "mirror stays for the read model to drop");
});

test("run: two-signal command where the snapshot wins clears the mirror immediately", async () => {
  const world = createWorld({ behaviour: { commandRowDelayMs: 5_000 } });
  const { value: outcome } = await world.clock.settle(
    world.runner.run(
      renameCommand(world, "Chess", { confirm: { signals: "snapshot_or_command" }, mirror: { state: { name: "Chess" } } }),
    ),
  );

  assert.equal(outcome.confirmedBy, "snapshot");
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined);
});

test("run: command row fails first, then the snapshot confirms -> confirmed by snapshot as a fallback", async () => {
  const world = createWorld({ behaviour: { rowFailsButApplies: "Ack lost.", snapshotDelayMs: 500 } });
  const { value: outcome } = await world.clock.settle(
    world.runner.run(
      renameCommand(world, "Chess", { confirm: { signals: "snapshot_or_command" }, mirror: { state: { name: "Chess" } } }),
    ),
  );

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.confirmedBy, "snapshot");
  assert.equal(outcome.fallbackFrom, "command");
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined);
});

test("run: snapshot signal fails first, then the command row confirms -> confirmed by command as a fallback", async () => {
  const world = createWorld({ behaviour: { publishSnapshots: false } });
  world.ports.devices.peek = () => {
    throw new Error("cache exploded");
  };
  const { value: outcome } = await world.clock.settle(
    world.runner.run(
      renameCommand(world, "Chess", { confirm: { signals: "snapshot_or_command" }, mirror: { state: { name: "Chess" } } }),
    ),
  );

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.confirmedBy, "command");
  assert.equal(outcome.fallbackFrom, "snapshot");
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined, "fallback confirmation drops the mirror");
  await world.clock.advance(13_000);
  assert.deepEqual(world.snapshotRequests, [], "no catch-up refresh on the fallback path");
});

test("run: both signals fail -> the first failure is the one reported", async () => {
  const world = createWorld({ behaviour: { rejectEverythingWith: "Day is outside the board window." } });
  world.ports.devices.peek = () => {
    throw new Error("cache exploded");
  };
  const { value: outcome } = await world.clock.settle(
    world.runner.run(renameCommand(world, "Chess", { confirm: { signals: "snapshot_or_command" } })),
  );
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.failure.code, "request_failed");
  assert.equal(outcome.failure.cause.message, "cache exploded");
});

test("run: requireRevisionAdvance blocks a matching snapshot whose revision did not move", async () => {
  const strict = createWorld({ behaviour: { online: false } });
  strict.clock.at(50, () => strict.publishSnapshot({ name: "Chess" }));
  const strictRun = await strict.clock.settle(strict.runner.run(renameCommand(strict, "Chess")));
  assert.equal(strictRun.value.status, "unconfirmed");
  assert.ok(strictRun.elapsedMs >= 12_000);

  const relaxed = createWorld({ behaviour: { online: false } });
  relaxed.clock.at(50, () => relaxed.publishSnapshot({ name: "Chess" }));
  const relaxedRun = await relaxed.clock.settle(
    relaxed.runner.run(renameCommand(relaxed, "Chess", { confirm: { requireRevisionAdvance: false } })),
  );
  assert.equal(relaxedRun.value.status, "confirmed");
  assert.ok(relaxedRun.elapsedMs < 500);
});

test("run: asked again for something the board already reported, its yes to the first request is enough", async () => {
  // The report is in, so no newer one comes: only the command row still changes.
  const again = (signals) => {
    const world = createWorld({ behaviour: { commandRowDelayMs: 1_000, publishSnapshots: false }, device: { boardId: "habit-days" } });
    return world.clock.settle(
      world.runner.run({
        plan: () => ({
          confirm: { matches: (device) => device.recoveryState === "ready", signals },
          send: async () => ({ commandId: world.queueCommand("restore", { mutate: () => undefined }), receipt: { status: "queued" } }),
        }),
        target: { deviceId: DEVICE_ID, requireLive: true },
      }),
    );
  };
  const waited = await again("snapshot");
  assert.equal(waited.value.status, "unconfirmed");
  const { elapsedMs, value: outcome } = await again("snapshot_or_command");
  assert.equal(outcome.status, "confirmed");
  assert.ok(elapsedMs < 2_000);
});

test("run: a conflict reported by the RPC itself is retried with the refreshed revision", async () => {
  const world = createWorld({ behaviour: { rpcErrorOnce: new Error("Runtime revision conflict.") }, board: { revision: 11 }, cloud: { runtimeRevision: 10 } });
  let resolves = 0;
  world.ports.devices.resolve = async () => {
    resolves += 1;
    if (resolves > 1) {
      world.publishSnapshot();
    }
    return world.cloud();
  };
  const { value: outcome } = await world.clock.settle(
    world.runner.run(renameCommand(world, "Chess", { confirm: { signals: "snapshot_or_command" }, retryOnConflict: true })),
  );

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(world.sends, [
    { baseRevision: 10, name: "Chess" },
    { baseRevision: 11, name: "Chess" },
  ]);
});

test("run: an adapter that throws after the mirror is shown returns a typed failure and drops the mirror", async () => {
  const world = createWorld();
  const boom = new Error("store exploded");
  world.ports.overlay.clearConnectivityIssue = () => {
    throw boom;
  };
  const { value: outcome } = await world.clock.settle(
    world.runner.run(renameCommand(world, "Chess", { mirror: { release: "by_read_model", state: { name: "Chess" } } })),
  );

  assert.equal(outcome.status, "failed");
  assert.equal(outcome.failure.cause, boom);
  assert.equal(outcome.attempts, 1);
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined);
});

test("run: a background settle whose device read throws still releases the mirror", async () => {
  const world = createWorld();
  const run = world.runner.run(
    renameCommand(world, "Chess", {
      mirror: { release: { settle: () => false, timeoutMs: 30_000 }, state: { name: "Chess" } },
    }),
  );
  const { value: outcome } = await world.clock.settle(run);
  assert.equal(outcome.status, "confirmed");
  assert.ok(world.overlayState.mirror[DEVICE_ID]);

  world.ports.devices.peek = () => {
    throw new Error("cache exploded");
  };
  await world.clock.advance(500);
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined);
});

test("run: confirmation can be declared not required", async () => {
  const world = createWorld({ behaviour: { online: false } });
  const { elapsedMs, value: outcome } = await world.clock.settle(
    world.runner.run(
      renameCommand(world, "Chess", { confirm: { required: () => false }, mirror: { state: { name: "Chess" } } }),
    ),
  );

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.confirmedBy, "not_required");
  assert.equal(elapsedMs, 0);
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined);
});

test("run: failure clears the pending mirror and hands back the original error", async () => {
  const rpcError = new Error("Failed to save history draft.");
  const world = createWorld({ behaviour: { rpcError } });
  const { value: outcome } = await world.clock.settle(
    world.runner.run(renameCommand(world, "Chess", { mirror: { state: { name: "Chess" } } })),
  );

  assert.equal(outcome.status, "failed");
  assert.equal(outcome.failure.cause, rpcError);
  assert.deepEqual(world.events, ["mirror-clear", "mirror-set", "mirror-clear"]);
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined);
});

test("run: a rejected command surfaces the board's reason, typed", async () => {
  const world = createWorld({ behaviour: { rejectEverythingWith: "Day is outside the board window." } });
  const { value: outcome } = await world.clock.settle(
    world.runner.run(renameCommand(world, "Chess", { confirm: { signals: "snapshot_or_command" } })),
  );

  assert.equal(outcome.status, "failed");
  assert.deepEqual(outcome.failure, {
    code: "command_rejected",
    detail: "Day is outside the board window.",
    seenBy: "command",
  });
});

test("run: retryOnConflict retries once with the refreshed revision", async () => {
  const world = createWorld({ board: { revision: 11 }, cloud: { runtimeRevision: 10 } });
  // The cloud catches up with the board's revision shortly after the first attempt is rejected.
  world.clock.at(200, () => world.publishSnapshot());
  const { value: outcome } = await world.clock.settle(
    world.runner.run(
      renameCommand(world, "Chess", { confirm: { signals: "snapshot_or_command" }, retryOnConflict: true }),
    ),
  );

  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(world.sends, [
    { baseRevision: 10, name: "Chess" },
    { baseRevision: 11, name: "Chess" },
  ]);
  assert.deepEqual(world.overlayState.conflict, {});
});

test("run: the retry hands over the board as it is now, the first try doesn't", async () => {
  const world = createWorld({ board: { revision: 11 }, cloud: { runtimeRevision: 10 } });
  world.clock.at(200, () => world.publishSnapshot());
  const seen = [];
  const command = renameCommand(world, "Chess", { confirm: { signals: "snapshot_or_command" }, retryOnConflict: true });
  const plan = command.plan();
  await world.clock.settle(
    world.runner.run({
      ...command,
      plan: () => ({
        ...plan,
        send: (context) => {
          seen.push(context.refreshed?.runtimeRevision ?? null);
          return plan.send(context);
        },
      }),
    }),
  );
  assert.deepEqual(seen, [null, 11]);
});

test("run: after a retry the mirror is the one of what was sent, and a newer board replaces it", async () => {
  const world = createWorld({ behaviour: { publishSnapshots: false }, board: { revision: 11 }, cloud: { runtimeRevision: 10 } });
  world.clock.at(200, () => world.publishSnapshot());
  const command = renameCommand(world, "Chess", {
    confirm: { signals: "snapshot_or_command" },
    mirror: { showFrom: "command_confirmed", state: { name: "First try" } },
    retryOnConflict: true,
  });
  const plan = command.plan();
  const { value: outcome } = await world.clock.settle(
    world.runner.run({
      ...command,
      plan: () => ({
        ...plan,
        send: async (context) => ({ ...(await plan.send(context)), ...(context.refreshed ? { mirrorState: { name: "Second try" } } : {}) }),
      }),
    }),
  );
  assert.equal(outcome.confirmedBy, "command");
  const mirror = world.overlayState.mirror[DEVICE_ID];
  assert.deepEqual(mirror, { madeOnRevision: 11, name: "Second try" });

  const board = { name: "Whatever the board says", runtimeRevision: 12 };
  assert.equal(historyView.applyPendingMirrorState(board, mirror), board);
  assert.equal(historyView.deviceMatchesPendingMirrorState(board, mirror), true, "dropped, though it never matches");
  assert.equal(historyView.applyPendingMirrorState({ ...board, runtimeRevision: 11 }, mirror).name, "Second try");
});

test("run: conflict with no newer revision to retry on, or a second conflict, is a typed conflict", async () => {
  const stuck = createWorld({ behaviour: { rejectEverythingWith: CONFLICT } });
  const stuckOutcome = (
    await stuck.clock.settle(
      stuck.runner.run(renameCommand(stuck, "Chess", { confirm: { signals: "snapshot_or_command" }, retryOnConflict: true })),
    )
  ).value;
  assert.equal(stuckOutcome.status, "conflict");
  assert.equal(stuck.sends.length, 1, "same revision: nothing to retry with");

  const twice = createWorld({ behaviour: { rejectEverythingWith: CONFLICT } });
  twice.clock.at(200, () => {
    twice.board.revision = 11;
    twice.publishSnapshot();
  });
  const twiceOutcome = (
    await twice.clock.settle(
      twice.runner.run(renameCommand(twice, "Chess", { confirm: { signals: "snapshot_or_command" }, retryOnConflict: true })),
    )
  ).value;
  assert.equal(twiceOutcome.status, "conflict");
  assert.equal(twiceOutcome.attempts, 2);
  assert.equal(twice.sends.length, 2);
  assert.equal(twiceOutcome.failure.detail, CONFLICT);

  const noRetry = createWorld({ behaviour: { rejectEverythingWith: CONFLICT } });
  const noRetryOutcome = (await noRetry.clock.settle(noRetry.runner.run(renameCommand(noRetry, "Chess")))).value;
  assert.equal(noRetryOutcome.status, "conflict");
  assert.equal(noRetry.overlayState.conflict[DEVICE_ID], 10, "snapshot-path conflicts mark the device for recovery");
});

test("run: background settle keeps the mirror until totals match, and drops it at the settle timeout otherwise", async () => {
  const mirror = (settleTotal) => ({
    release: { settle: (device) => device.recordedDaysTotal === settleTotal, timeoutMs: 30_000 },
    state: { name: "Chess", recordedDaysTotal: settleTotal },
  });

  const world = createWorld();
  const { value: outcome } = await world.clock.settle(world.runner.run(renameCommand(world, "Chess", { mirror: mirror(9) })));
  assert.equal(outcome.status, "confirmed");
  await world.clock.advance(5_000);
  assert.ok(world.overlayState.mirror[DEVICE_ID], "name confirmed, totals not settled: mirror stays");
  world.board.recorded = 9;
  world.publishSnapshot();
  await world.clock.advance(200);
  assert.equal(world.overlayState.mirror[DEVICE_ID], undefined, "totals match: mirror dropped");

  const never = createWorld();
  await never.clock.settle(never.runner.run(renameCommand(never, "Chess", { mirror: mirror(9) })));
  await never.clock.advance(29_000);
  assert.ok(never.overlayState.mirror[DEVICE_ID]);
  await never.clock.advance(2_000);
  assert.equal(never.overlayState.mirror[DEVICE_ID], undefined);
  assert.deepEqual(never.overlayState.connectivity, {});
});

test("run: 'by_read_model' leaves the mirror in place after confirmation", async () => {
  const world = createWorld();
  await world.clock.settle(
    world.runner.run(renameCommand(world, "Chess", { mirror: { release: "by_read_model", state: { name: "Chess" } } })),
  );
  await world.clock.advance(1_000);
  assert.deepEqual(world.overlayState.mirror[DEVICE_ID], { name: "Chess" });
});

test("run: offline or missing device fails with a code and never sends", async () => {
  const offline = createWorld({ cloud: { isLive: false } });
  const offlineOutcome = (await offline.clock.settle(offline.runner.run(renameCommand(offline, "Chess")))).value;
  assert.deepEqual(offlineOutcome.failure, { code: "device_offline" });
  assert.deepEqual(offline.sends, []);

  const allowed = (
    await offline.clock.settle(offline.runner.run(renameCommand(offline, "Chess", { target: { requireLive: false } })))
  ).value;
  assert.equal(allowed.status, "confirmed");

  const missing = createWorld();
  missing.ports.devices.resolve = async () => null;
  const missingOutcome = (await missing.clock.settle(missing.runner.run(renameCommand(missing, "Chess")))).value;
  assert.deepEqual(missingOutcome.failure, { code: "no_device" });
});

test("refreshSnapshot: confirmed when a new snapshot lands; 'unconfirmed' in the refresh phase otherwise", async () => {
  const world = createWorld();
  world.overlayState.connectivity[DEVICE_ID] = "checking";
  const { value: outcome } = await world.clock.settle(world.runner.refreshSnapshot({ deviceId: DEVICE_ID }));
  assert.equal(outcome.status, "confirmed");
  assert.deepEqual(world.overlayState.connectivity, {});

  const silent = createWorld({ behaviour: { online: false } });
  const { elapsedMs, value: silentOutcome } = await silent.clock.settle(
    silent.runner.refreshSnapshot({ connectivityIssuePhase: "confirmed", deviceId: DEVICE_ID, timeoutMs: 8_000 }),
  );
  assert.equal(silentOutcome.status, "unconfirmed");
  assert.equal(silentOutcome.phase, "snapshot_refresh");
  assert.ok(elapsedMs >= 8_000 && elapsedMs < 8_200);
  assert.equal(silent.overlayState.connectivity[DEVICE_ID], "confirmed");
});

test("lanes: tasks for one device run in order; other devices are not blocked; a rejection does not block the lane", async () => {
  const clock = createClock();
  const lanes = roundtrip.createDeviceCommandLanes({ schedule: clock.schedule });
  const order = [];
  let releaseFirst;
  const first = lanes.run("a", async (ticket) => {
    await new Promise((resolve) => (releaseFirst = resolve));
    order.push("a1");
    return ticket;
  });
  const failing = lanes.run("a", async () => {
    order.push("a2");
    throw new Error("task failed");
  });
  const third = lanes.run("a", async (ticket) => {
    order.push("a3");
    return ticket;
  });
  const other = lanes.run("b", async () => {
    order.push("b1");
  });

  await other;
  assert.deepEqual(order, ["b1"]);
  releaseFirst();
  const firstTicket = await first;
  await assert.rejects(failing, /task failed/);
  const thirdTicket = await third;
  assert.deepEqual(order, ["b1", "a1", "a2", "a3"]);
  assert.equal(lanes.isCurrent("a", firstTicket), false);
  assert.equal(lanes.isCurrent("a", thirdTicket), true);
  assert.equal(clock.pendingTimers(), 0, "deadline timers are cancelled once their task settles");
});

test("lanes: a task that never settles releases the lane at the deadline and stops being current", async () => {
  const clock = createClock();
  const lanes = roundtrip.createDeviceCommandLanes({ deadlineMs: 90_000, schedule: clock.schedule });
  let hungTicket;
  let released = 0;
  void lanes.run(
    "a",
    (ticket) => {
      hungTicket = ticket;
      return new Promise(() => undefined);
    },
    { onRelease: () => (released += 1) },
  );
  let ran = false;
  const next = lanes.run("a", async (ticket) => {
    ran = true;
    return ticket;
  });

  await clock.advance(89_999);
  assert.equal(ran, false);
  assert.equal(lanes.isCurrent("a", hungTicket), true);
  await clock.advance(2);
  const nextTicket = await next;
  assert.equal(released, 1);
  assert.equal(lanes.isCurrent("a", hungTicket), false);
  assert.equal(lanes.isCurrent("a", nextTicket), true);
});

test("lanes: idle lanes beyond the remembered handful are forgotten, busy ones are kept", async () => {
  const clock = createClock();
  const lanes = roundtrip.createDeviceCommandLanes({ schedule: clock.schedule });
  const firstTicket = await lanes.run("device-0", async (ticket) => ticket);
  for (let index = 1; index <= 40; index += 1) {
    await lanes.run(`device-${index}`, async (ticket) => ticket);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(lanes.isCurrent("device-0", firstTicket), false, "oldest idle lane was pruned");
  const lastTicket = await lanes.run("device-40", async (ticket) => ticket);
  assert.equal(lanes.isCurrent("device-40", lastTicket), true);
});

test("messages: typed problems become the same errors the screens always showed", () => {
  const timeout = "The device did not confirm today's state in time.";
  const text = (problem, extra = {}) => messages.commandProblemToError(problem, { timeout, ...extra }).message;
  const failed = (failure, phase = "command") => ({ attempts: 1, deviceId: DEVICE_ID, failure, phase, status: "failed" });

  assert.equal(text({ attempts: 1, deviceId: DEVICE_ID, phase: "command", status: "unconfirmed" }), timeout);
  assert.equal(
    text({ attempts: 0, deviceId: DEVICE_ID, phase: "snapshot_refresh", status: "unconfirmed" }),
    "The device did not publish a fresh runtime snapshot in time.",
  );
  assert.equal(
    text({ attempts: 0, deviceId: DEVICE_ID, phase: "snapshot_refresh", status: "unconfirmed" }, { refreshTimeout: "custom" }),
    "custom",
  );
  assert.equal(text(failed({ code: "no_device" })), "No AddOne device is active.");
  assert.equal(
    text(failed({ code: "device_offline" })),
    "Your board is offline.",
  );
  assert.equal(text(failed({ code: "board_date_missing" })), "The device board is missing today's date.");
  assert.equal(text(failed({ code: "board_date_changed" })), "The board date changed. Try again.");
  assert.equal(text(failed({ code: "habit_changed" })), "A new habit was started on this board. Try again.");
  assert.equal(text(failed({ code: "superseded" })), timeout);
  assert.equal(text(failed({ code: "command_rejected", detail: "Board busy.", seenBy: "snapshot" })), "Board busy.");
  assert.equal(text(failed({ code: "command_rejected", detail: null, seenBy: "command" })), timeout);
  assert.equal(
    text(failed({ code: "command_rejected", detail: null, seenBy: "snapshot" })),
    "The device rejected the requested change.",
  );
  assert.equal(
    text({ ...failed({ code: "command_rejected", detail: CONFLICT, seenBy: "command" }), status: "conflict" }),
    CONFLICT,
  );

  const cancelled = Object.assign(new Error("CancelledError"), { name: "CancelledError" });
  assert.equal(
    messages.commandProblemToError(failed({ cause: cancelled, code: "request_failed" }), { timeout }),
    cancelled,
    "RPC errors are handed back as the same object",
  );
});

test("messages: requireConfirmed returns confirmed outcomes and throws the translated error otherwise", () => {
  const confirmed = { attempts: 1, confirmedBy: "snapshot", deviceId: DEVICE_ID, status: "confirmed" };
  assert.equal(messages.requireConfirmed(confirmed, { timeout: "late" }), confirmed);
  assert.throws(
    () => messages.requireConfirmed({ attempts: 1, deviceId: DEVICE_ID, phase: "command", status: "unconfirmed" }, { timeout: "late" }),
    /^Error: late$/,
  );
});

test("messages: a failed History save never shows the server's or the board's own error text", () => {
  const say = (text, isStartSaved = false) => messages.historySaveProblem(new Error(text), { isStartSaved });
  const raw = "week_targets must be a 21-entry array of weekly targets between 1 and 7.";
  assert.equal(say(raw), "Something went wrong, and your days are not saved. Your changes are still on this page, so you can try again.");
  assert.match(say(raw, true), /your days are not saved\. The earlier start is saved\./);
  assert.match(say("Failed to apply one or more history updates."), /^Something went wrong/);
  assert.match(say(messages.DEVICE_OFFLINE_MESSAGE), /^Your board is offline/);
  // Trying again can't help here, so it doesn't say so.
  assert.equal(say(messages.NEW_HABIT_STARTED_MESSAGE), "A new habit was started on this board. The days on this page belong to the old habit, so they are not saved. Go back and open History again.");
  // The days may still arrive.
  assert.match(say("The device did not confirm the saved history draft in time."), /may not be saved/);
  assert.match(say("Your board didn't confirm the new start day. Try saving again."), /may not be saved/);
  for (const text of ["Failed to fetch", "The network connection was lost.", "The Internet connection appears to be offline."]) assert.match(say(text), /connection was lost.*may not be saved/);
});

test("messages: a restore the board hasn't answered says the days are safe; one that was never sent, or refused, doesn't", () => {
  const timeout = "The device did not finish recovering in time.";
  const textOf = (outcome) => {
    try {
      messages.requireRestored(outcome, { timeout });
    } catch (error) {
      return error.message;
    }
    return null;
  };
  assert.equal(textOf({ phase: "confirm", status: "unconfirmed" }), messages.RESTORE_WAITING_MESSAGE);
  assert.equal(textOf({ phase: "snapshot_refresh", status: "unconfirmed" }), messages.SNAPSHOT_REFRESH_TIMEOUT_MESSAGE);
  assert.equal(textOf({ failure: { code: "command_rejected", detail: null, seenBy: "command" }, status: "failed" }), timeout);
  assert.equal(textOf({ status: "confirmed" }), null);
});

test("messages: any error becomes a sentence for people, and a raw one the page's own fallback", () => {
  const say = (error) => messages.plainProblem(error, "That didn't go through. Try again.");
  for (const text of ["Failed to fetch", "Load failed", "No answer in time.", "Timed out contacting AddOne cloud."]) assert.match(say(new TypeError(text)), /^No connection\./);
  assert.match(say(new Error(messages.DEVICE_OFFLINE_MESSAGE)), /^Your board is offline\. /);
  for (const text of ["The device did not clear its history in time.", "The device did not finish recovering in time.", messages.SNAPSHOT_REFRESH_TIMEOUT_MESSAGE]) assert.match(say(new Error(text)), /didn't answer in time/);
  for (const error of [new Error("today_row must be between 0 and 6."), new Error(messages.NO_ACTIVE_DEVICE_MESSAGE), "broken", null]) assert.equal(say(error), "That didn't go through. Try again.");
  assert.equal(say(new messages.PlainError("It came back online just now.")), "It came back online just now.");
  assert.throws(() => messages.requireRestored({ phase: "command", status: "unconfirmed" }, { timeout: "late" }), (error) => say(error) === messages.RESTORE_WAITING_MESSAGE);
});

test("messages: a failed check-in never shows raw text, and doesn't claim what isn't known", () => {
  const say = (text) => messages.checkInProblem(new Error(text));
  assert.equal(say("Failed to fetch"), "No connection. Your check-in may not have been saved.");
  assert.equal(messages.checkInProblem(new Error("Failed to fetch"), { isUndo: true }), "No connection. Today may still be checked in.");
  assert.equal(say(messages.DEVICE_OFFLINE_MESSAGE), "Your board is offline. You can still press its button.");
  assert.match(say("The device did not confirm today's state in time."), /Look at the board before you try again/);
  assert.equal(say("local_date must be YYYY-MM-DD."), "That didn't work. Try again.");
  assert.equal(messages.checkInProblem(messages.commandProblemToError({ failure: { code: "board_date_changed" }, phase: "command", status: "failed" }, { timeout: "late" })), "The board date changed. Try again.");
});
