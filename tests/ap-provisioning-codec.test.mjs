import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";

import { loadHotspotModules } from "./setup-hotspot-loader.mjs";

// The app's copy of the board's setup payload rules (lib/ap-provisioning-codec.ts)
// against the shared cases in tests/fixtures/provisioning-payload-cases.json,
// which record what firmware/src/provisioning_codec.cpp parseProvision answers.

let codec;
let cleanup = async () => undefined;
let cases;

before(async () => {
  const modules = await loadHotspotModules();
  codec = modules.codec;
  cleanup = modules.cleanup;
  cases = JSON.parse(
    await readFile(new URL("./fixtures/provisioning-payload-cases.json", import.meta.url), "utf8"),
  ).cases;
});

after(async () => {
  await cleanup();
});

test("shared cases: the app's checker gives the codec's answer for every body", () => {
  assert.ok(cases.length >= 40);
  for (const { error, json, name } of cases) {
    const result = codec.checkProvisioningPayload(JSON.parse(json));
    assert.equal(result.ok ? "none" : result.error, error, name);
  }
});

test("an accepted payload returns the exact JSON that is sealed, at most 1024 bytes", () => {
  const payload = {
    claim_token: "t".repeat(256),
    hardware_profile_hint: "addone-v1",
    onboarding_session_id: "3f2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b",
    schema_version: 1,
    wifi_password: "p".repeat(63),
    wifi_ssid: "\u{1F600}".repeat(8),
  };
  const result = codec.checkProvisioningPayload(payload);
  assert.equal(result.ok, true);
  assert.equal(result.json, JSON.stringify(payload));
  assert.ok(Buffer.byteLength(result.json) <= codec.PROVISIONING_MAX_PAYLOAD_BYTES);
});

test("the app refuses members the codec would ignore, and non-objects", () => {
  const ok = JSON.parse(cases[0].json);
  assert.deepEqual(codec.checkProvisioningPayload({ ...ok, extra: 1 }), { error: "not_json", ok: false });
  for (const bad of [null, [], "x", 1]) assert.equal(codec.checkProvisioningPayload(bad).ok, false);
  // undefined members are dropped by JSON, as the board would see them.
  assert.equal(codec.checkProvisioningPayload({ ...ok, wifi_password: undefined }).ok, true);
});

test("utf8ByteLength counts bytes and flags lone surrogates", () => {
  assert.equal(codec.utf8ByteLength("abc"), 3);
  assert.equal(codec.utf8ByteLength("é"), 2);
  assert.equal(codec.utf8ByteLength("€"), 3);
  assert.equal(codec.utf8ByteLength("\u{1F600}"), 4);
  assert.equal(codec.utf8ByteLength("\ud800"), null);
  assert.equal(codec.utf8ByteLength("a\udc00"), null);
});
