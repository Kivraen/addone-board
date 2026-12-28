import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The button and clock test of a new board on the setup page: after the
// install, over USB, never in the way. The board's side is its bench mode
// (FirmwareApp::processFactoryQaCommand_), played by web/setup/src/fake-board.ts.

let m;
before(async () => {
  m = await loadWebSetupModules();
});
after(() => m.cleanup());

const FAST = { answerTimeoutMs: 60, clockRunMs: 1100, infoWindowMs: 400, listenMs: 80, probeAskAfterMs: 15, resetPulseMs: 1, scanTimeoutMs: 60 };

async function start(scenario, wrap = (board) => board.port) {
  const board = await m.fake.createFakeBoard({ scenario, speed: 0 });
  const port = wrap(board);
  const device = m.usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: () => board.openLoader(board.port),
    release: board.release,
    requestPort: async () => port,
    timing: FAST,
  });
  const runner = m.run.createSetupRunner({ browserSupported: true, device, faultOf: m.usb.usbFaultOf, release: board.release });
  runner.start();
  await until(runner, ({ state }) => state.name === "plan_ready");
  return { board, runner };
}

function until(runner, predicate, ms = 6000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`timed out in ${runner.snapshot().state.name}`));
    }, ms);
    const stop = runner.subscribe((snapshot) => {
      if (!predicate(snapshot)) return;
      clearTimeout(timer);
      queueMicrotask(stop);
      resolve(snapshot);
    });
  });
}

const inTest = ({ state }) => state.name === "testing";
const clockKnown = ({ state }) => state.ctx.test?.clock != null;
const signIn = ({ state }) => state.name === "signing_in";

test("a new board: three presses and a running clock pass, and setup goes on", async () => {
  const { board, runner } = await start("new_board");
  runner.accept({ erase: true });
  await until(runner, inTest);
  // Presses count while the clock is still being looked at.
  board.pressButton();
  await until(runner, ({ state }) => state.ctx.test.presses === 1);
  assert.equal((await until(runner, clockKnown)).state.ctx.test.clock, "working");
  board.pressButton();
  board.pressButton();
  board.pressButton();
  const passed = await until(runner, ({ state }) => state.ctx.test.presses === 3);
  assert.equal(m.machine.testPassed(passed.state.ctx.test), true);
  runner.send({ type: "LEAVE_TEST" });
  await until(runner, signIn);
  assert.equal(board.world.commandsReceived.at(-1), "qa_exit");
  // No light test over USB: the panel has no power yet, and USB could not feed it.
  assert.equal(board.world.commandsReceived.includes("led_test"), false);
  runner.dispose();
});

test("no clock chip: it says so, and the person can go on", async () => {
  const { board, runner } = await start("test_no_clock");
  runner.accept({ erase: true });
  const { state } = await until(runner, clockKnown);
  assert.equal(state.ctx.test.clock, "missing");
  assert.equal(board.world.commandsReceived.includes("rtc_set"), false);
  runner.send({ type: "LEAVE_TEST" });
  const next = await until(runner, signIn);
  assert.equal(m.machine.testPassed(next.state.ctx.test), false);
  runner.dispose();
});

test("skipped at once: it waits until the board is out of the test", async () => {
  const { board, runner } = await start("new_board");
  runner.accept({ erase: true });
  await until(runner, inTest);
  runner.send({ type: "LEAVE_TEST" });
  assert.equal(runner.snapshot().state.name, "testing");
  await until(runner, signIn);
  assert.equal(board.world.commandsReceived.at(-1), "qa_exit");
  runner.dispose();
});

test("a board that never confirms the end of the test is restarted, or it would not join the Wi-Fi", async () => {
  const decoder = new TextDecoder();
  const { board, runner } = await start("new_board", ({ port }) =>
    new Proxy(port, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "writable" || !value) return typeof value === "function" ? value.bind(target) : value;
        return {
          getWriter() {
            const writer = value.getWriter();
            return { releaseLock: () => writer.releaseLock(), write: async (bytes) => (decoder.decode(bytes).includes("qa_exit") ? undefined : writer.write(bytes)) };
          },
        };
      },
    }),
  );
  runner.accept({ erase: true });
  await until(runner, clockKnown);
  const before = board.world.resets;
  runner.send({ type: "LEAVE_TEST" });
  await until(runner, signIn);
  assert.equal(board.world.resets, before + 1);
  runner.dispose();
});

// A port whose writes of qa_exit fail with the cable still in.
function exitFails(port, signalsFail) {
  const decoder = new TextDecoder();
  let failed = false;
  return new Proxy(port, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === "setSignals") return async (signals) => {
        if (failed && signalsFail) throw new Error("signals failed");
        return value.call(target, signals);
      };
      if (key !== "writable" || !value) return typeof value === "function" ? value.bind(target) : value;
      return {
        getWriter() {
          const writer = value.getWriter();
          return {
            releaseLock: () => writer.releaseLock(),
            write: async (bytes) => {
              if (!decoder.decode(bytes).includes("qa_exit")) return writer.write(bytes);
              failed = true;
              throw new Error("write failed");
            },
          };
        },
      };
    },
  });
}

test("the end of the test can't be written: the board is restarted, and setup goes on", async () => {
  const { board, runner } = await start("new_board", ({ port }) => exitFails(port, false));
  runner.accept({ erase: true });
  await until(runner, clockKnown);
  const before = board.world.resets;
  runner.send({ type: "LEAVE_TEST" });
  await until(runner, signIn);
  assert.equal(board.world.resets, before + 1);
  runner.dispose();
});

test("neither the end nor a restart works: setup does not go on with a board in the test", async () => {
  const { runner } = await start("new_board", ({ port }) => exitFails(port, true));
  runner.accept({ erase: true });
  await until(runner, clockKnown);
  runner.send({ type: "LEAVE_TEST" });
  const { state } = await until(runner, ({ state: now }) => now.name !== "testing");
  assert.equal(state.name, "failed");
  assert.equal(state.failure?.code, "disconnected");
  runner.dispose();
});

test("Start over in the middle of the test takes the board out of it", async () => {
  const { board, runner } = await start("new_board");
  runner.accept({ erase: true });
  await until(runner, inTest);
  runner.cancel();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(runner.snapshot().state.name, "choose_path");
  assert.equal(board.world.commandsReceived.at(-1), "qa_exit");
  runner.dispose();
});

test("only a new board is tested; one without the test goes on as before", async () => {
  const info = { firmware_version: "2.2.1", hardware_uid: "AK_FAKE0123456789ABCDEF01" };
  const base = m.machine.initialSetupState();
  const reading = { ...base, ctx: { ...base.ctx, path: "usb" }, name: "reading_board" };
  const read = (extra) => m.machine.reduce(reading, { info: { ...info, ...extra }, type: "INFO" });
  assert.deepEqual(read({}).effects, [{ type: "startTest" }]);
  for (const extra of [{ has_operating_token: true, ready_for_tracking: true }, { ready_for_tracking: true }, { pending_claim: true }, { standalone: true }]) {
    assert.equal(read(extra).effects.some((effect) => effect.type === "startTest"), false, JSON.stringify(extra));
  }
  const without = m.machine.reduce(read({}).state, { type: "TEST_ENDED" }).state;
  assert.equal(without.name, "signing_in");
  assert.equal(without.ctx.test, null);

  // Passed before the cable came out: not asked again on the same board.
  const passed = { board: info.hardware_uid, clock: "working", held: false, leaving: true, presses: 3, restarted: false };
  const again = m.machine.reduce({ ...reading, ctx: { ...reading.ctx, test: passed } }, { info, type: "INFO" });
  assert.equal(again.state.name, "signing_in");
});

test("a button that stays down, and a board that restarts, are no pass", () => {
  const base = m.machine.initialSetupState();
  const fresh = { board: "AK_1", clock: "working", held: false, leaving: false, presses: 3, restarted: false };
  const testing = { ...base, ctx: { ...base.ctx, test: fresh }, name: "testing" };
  const hear = (state, signal) => m.machine.reduce(state, { signal, type: "TEST_SIGNAL" }).state;
  assert.equal(m.machine.testPassed(testing.ctx.test), true);
  assert.equal(hear(testing, "hold").ctx.test.held, true);
  assert.equal(m.machine.testPassed(hear(testing, "hold").ctx.test), false);
  assert.equal(m.machine.testPassed(hear(hear(testing, "hold"), "press").ctx.test), true);
  assert.equal(hear(hear(testing, "hold"), "press").ctx.test.held, false);
  assert.equal(m.machine.testPassed(hear(testing, "restarted").ctx.test), false);
});

test("a board that starts again during the test is told from the start after the install", async () => {
  const { board, runner } = await start("new_board");
  runner.accept({ erase: true });
  const { state } = await until(runner, clockKnown);
  assert.equal(state.ctx.test.restarted, false);
  // Pressing shorts its power: it goes off and boots.
  await board.port.setSignals({ dataTerminalReady: false, requestToSend: true });
  await board.port.setSignals({ dataTerminalReady: false, requestToSend: false });
  await until(runner, ({ state: now }) => now.ctx.test?.restarted === true);
  runner.dispose();
});
