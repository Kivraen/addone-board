import assert from "node:assert/strict";
import test from "node:test";

import { appUpdateText, isNewer, versionInStore } from "../lib/app-version.ts";

test("versions are compared as numbers", () => {
  assert.equal(isNewer("2.10.0", "2.9.9"), true);
  assert.equal(isNewer("2.3", "2.3.0"), false);
  // An app from TestFlight, or a store record that is a few hours old.
  assert.equal(isNewer("2.2.0", "2.3.0"), false);
  assert.equal(isNewer("", "2.3.0"), false);
});

test("Apple's answer gives a version, and anything else gives none", () => {
  assert.equal(versionInStore({ resultCount: 1, results: [{ version: "2.3.0" }] }), "2.3.0");
  for (const answer of [null, {}, { results: [] }, { results: [{ version: 2 }] }, { results: [{ version: "soon" }] }, "x"]) assert.equal(versionInStore(answer), null);
});

test("without an answer the app claims nothing", () => {
  assert.equal(appUpdateText("unknown", null), null);
  assert.equal(appUpdateText("ready", "2.3.0"), "2.3.0 is in the App Store");
});
