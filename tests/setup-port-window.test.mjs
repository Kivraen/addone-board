import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The browser's port window: what it lists, the picture of it, and a wrong pick.

let m;
let cleanup = async () => undefined;

before(async () => {
  m = await loadWebSetupModules();
  cleanup = m.cleanup;
});

after(async () => {
  await cleanup();
});

test("the window lists the USB chips of ESP32 boards, and every port on request", () => {
  const ids = m.portWindow.portRequest(false).filters.map((filter) => filter.usbVendorId);
  for (const id of [0x1a86, 0x10c4, 0x0403, 0x067b, 0x303a]) assert.ok(ids.includes(id), id.toString(16));
  assert.deepEqual(m.portWindow.portRequest(true), {});
});

test("the picture shows a port as this computer names it", () => {
  assert.equal(m.portWindow.examplePort("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "USB Serial (cu.usbserial-10)");
  assert.equal(m.portWindow.examplePort("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "USB Serial (COM3)");
  assert.equal(m.portWindow.examplePort("Mozilla/5.0 (X11; Linux x86_64)"), "USB Serial (ttyUSB0)");
});

test("after Start over the port is asked for again; a plain reconnect keeps it", async () => {
  const board = await m.fake.createFakeBoard({ scenario: "new", speed: 0 });
  let asked = 0;
  const device = m.usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: () => {
      asked += 1;
      return board.requestPort();
    },
  });
  await device.connect();
  await device.connect();
  assert.equal(asked, 1);
  device.abort();
  await device.connect();
  assert.equal(asked, 2);
  device.abort();
});
