import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";

import { loadSetupModules } from "./setup-test-loader.mjs";

let serial;
let repoRoot;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadSetupModules();
  serial = modules.serial;
  repoRoot = modules.repoRoot;
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
});

const bytes = (text) => new TextEncoder().encode(text);

test("crc32 matches the standard check value and the firmware's shared vector", () => {
  assert.equal(serial.crc32(bytes("123456789")), 0xcbf43926);
  assert.equal(serial.crc32Hex(bytes("")), "00000000");
  // Same line and value as firmware/test/host/provisioning_host_tests.cpp.
  assert.equal(serial.crc32Hex(bytes('{"cmd":"setup_info","id":"1"}')), "2c86fe0c");
});

test("encodeCommand ends the object with a check over every byte before it", () => {
  const sent = serial.encodeCommand("setup_info", "1");
  const text = new TextDecoder().decode(sent.wire);
  assert.equal(text, '{"cmd":"setup_info","id":"1","tx":{"len":28,"crc32":"500af7e5"}}\n');
  assert.deepEqual(sent.tx, { crc32: "500af7e5", len: 28 });
  assert.equal(serial.crc32Hex(bytes('{"cmd":"setup_info","id":"1"')), "500af7e5");
  assert.equal(sent.length, sent.body.length);
  assert.equal(sent.crc32, serial.crc32Hex(sent.body));
  assert.deepEqual(JSON.parse(text), { cmd: "setup_info", id: "1", tx: { crc32: "500af7e5", len: 28 } });
});

test("encodeCommand writes the shared vectors byte for byte", async () => {
  const vectors = JSON.parse(await readFile(path.join(repoRoot, "firmware/test/vectors/setup_serial_v1.json"), "utf8"));
  assert.equal(vectors.scheme, "addone-setup-serial-v1");
  for (const item of vectors.commands) {
    const sent = serial.encodeCommand(item.cmd, item.id, item.fields);
    assert.equal(Buffer.from(sent.body).toString("hex"), item.line_hex, item.cmd);
    assert.deepEqual(sent.tx, { crc32: item.tx_crc32, len: item.tx_len });
    assert.equal(sent.length, item.rx_len);
    assert.equal(sent.crc32, item.rx_crc32);
  }
});

test("encodeCommand counts UTF-8 bytes and never puts a raw newline in the line", () => {
  const sent = serial.encodeCommand("setup_provision", "p-1", { wifi_password: "pass\nword", wifi_ssid: "Café" });
  const text = new TextDecoder().decode(sent.body);
  assert.ok(!text.includes("\n"));
  assert.equal(sent.length, bytes(text).length);
  assert.ok(sent.length > text.length - 1); // é is two bytes
});

test("encodeCommand refuses a line over 1024 bytes, a bad id, or overriding cmd/id", () => {
  assert.throws(() => serial.encodeCommand("setup_provision", "1", { claim_token: "x".repeat(1100) }), serial.CommandTooLongError);
  assert.throws(() => serial.encodeCommand("setup_info", "has space"));
  assert.throws(() => serial.encodeCommand("setup_info", ""));
  assert.throws(() => serial.encodeCommand("setup_info", "i".repeat(41)));
  assert.throws(() => serial.encodeCommand("setup_info", "1", { cmd: "qa_status" }));
  assert.throws(() => serial.encodeCommand("setup_info", "1", { id: "2" }));
  assert.throws(() => serial.encodeCommand("setup_info", "1", { tx: {} }));
  // Exactly at the limit is fine.
  // Exactly at the limit is fine (the check's own length grows by a digit at 100 and 1000).
  const fits = (n) => {
    try {
      return serial.encodeCommand("setup_provision", "1", { pad: "x".repeat(n) }).length;
    } catch {
      return null;
    }
  };
  let pad = 0;
  while (fits(pad + 1) !== null) pad += 1;
  assert.equal(fits(pad), 1024);
  assert.throws(() => serial.encodeCommand("setup_provision", "1", { pad: "x".repeat(pad + 1) }), serial.CommandTooLongError);
});

test("LineDecoder survives noise, split lines and split UTF-8 characters", () => {
  const decoder = new serial.LineDecoder();
  const stream = bytes(
    'ets Jun  8 2016 00:22:57\r\nAddOne firmware 2.0.0\n{"type":"setup_event","event":"wifi_connecting"}\n' +
      '{"type":"setup_response","id":"1","cmd":"setup_info","ok":true,"result":{"hardware_uid":"AK_X","ssid":"Café"},"rx":{"len":29,"crc32":"2C86FE0C"}}\n',
  );
  const messages = [];
  // Cut the stream at every byte.
  for (let i = 0; i < stream.length; i += 1) {
    messages.push(...decoder.push(stream.subarray(i, i + 1)));
  }
  assert.deepEqual(
    messages.map((m) => m.kind),
    ["text", "text", "setup_event", "setup_response"],
  );
  assert.equal(messages[0].line, "ets Jun  8 2016 00:22:57");
  assert.equal(messages[2].event.event, "wifi_connecting");
  const response = messages[3];
  assert.equal(response.id, "1");
  assert.equal(response.ok, true);
  assert.equal(response.result.ssid, "Café");
  assert.deepEqual(response.rx, { crc32: "2c86fe0c", len: 29 });
});

test("parseBoardLine skips broken JSON, unknown types and unknown events", () => {
  assert.equal(serial.parseBoardLine('{"type":"setup_response","id":"1"').kind, "text");
  assert.equal(serial.parseBoardLine('{"type":"other"}').kind, "text");
  assert.equal(serial.parseBoardLine('{"type":"setup_event","event":"made_up"}').kind, "text");
  assert.equal(serial.parseBoardLine('{"type":"setup_response","ok":true}').kind, "text"); // no id
  assert.equal(serial.parseBoardLine("[1,2]").kind, "text");
  assert.equal(serial.parseBoardLine('{"type":"qa_response","id":"q","ok":true,"result":{"available":false}}').kind, "qa_response");
  const event = serial.parseBoardLine('{"type":"setup_event","event":"wifi_failed","reason":"wrong_password","final":true}');
  assert.deepEqual(event.event, { event: "wifi_failed", final: true, reason: "wrong_password" });
  assert.equal(serial.parseBoardLine('{"type":"setup_response","id":"1","rx":{"len":-1,"crc32":"zz"}}').rx, null);
});

test("LineDecoder drops an overlong line and resynchronises at the next newline", () => {
  const decoder = new serial.LineDecoder();
  const junk = new Uint8Array(serial.MAX_RECEIVED_LINE_BYTES + 10).fill(0x41);
  assert.deepEqual(decoder.push(junk), []);
  const messages = decoder.push(bytes('tail\n{"type":"setup_event","event":"claimed"}\n'));
  assert.equal(messages.length, 1);
  assert.equal(messages[0].kind, "setup_event");
});

test("echo check and resend: same id on mismatch or silence, fail after three sends", () => {
  const sent = serial.encodeCommand("setup_provision", "p-1", { wifi_ssid: "Net" });
  const good = { kind: "response", rx: { crc32: sent.crc32, len: sent.length } };
  const bad = { kind: "response", rx: { crc32: sent.crc32, len: sent.length - 1 } };
  assert.equal(serial.checkEcho(sent, good), "match");
  assert.equal(serial.checkEcho(sent, bad), "mismatch");
  assert.equal(serial.checkEcho(sent, { rx: null }), "missing");

  assert.deepEqual(serial.nextExchangeStep(sent, good, 1), { action: "done" });
  assert.deepEqual(serial.nextExchangeStep(sent, bad, 1), { action: "resend" });
  assert.deepEqual(serial.nextExchangeStep(sent, bad, 2), { action: "resend" });
  assert.deepEqual(serial.nextExchangeStep(sent, bad, 3), { action: "fail", reason: "unreliable_link" });
  assert.deepEqual(serial.nextExchangeStep(sent, { kind: "timeout" }, 1), { action: "resend" });
  assert.deepEqual(serial.nextExchangeStep(sent, { kind: "timeout" }, 3), { action: "fail", reason: "no_answer" });
});

test("a damaged line refused by the board is resent with the same id, then fails", () => {
  const sent = serial.encodeCommand("setup_provision", "p-1", {});
  for (const error of ["check_mismatch", "check_missing", "line_too_long"]) {
    assert.deepEqual(serial.nextExchangeStep(sent, { error, kind: "response", rx: null }, 1), { action: "resend" });
    assert.deepEqual(serial.nextExchangeStep(sent, { error, kind: "response", rx: null }, 3), {
      action: "fail",
      reason: "unreliable_link",
    });
  }
});

test("an answer without the rx echo, or naming the line invalid, is resent like damage", () => {
  for (const cmd of ["setup_provision", "setup_info", "setup_scan", "setup_cancel"]) {
    const sent = serial.encodeCommand(cmd, "p-1", {});
    for (const outcome of [
      { kind: "response", rx: null },
      { error: "invalid_command", kind: "response", rx: null },
      { error: "id_invalid", kind: "response", rx: null },
      { error: "invalid_command", kind: "response", rx: { crc32: sent.crc32, len: sent.length } },
    ]) {
      assert.deepEqual(serial.nextExchangeStep(sent, outcome, 1), { action: "resend" }, `${cmd} ${outcome.error}`);
      assert.deepEqual(serial.nextExchangeStep(sent, outcome, 3), { action: "fail", reason: "unreliable_link" });
    }
  }
});
