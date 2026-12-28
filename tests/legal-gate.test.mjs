import assert from "node:assert/strict";
import test from "node:test";

import { plainAuthError } from "../lib/device-command-messages.ts";
import { asksForTerms } from "../lib/legal-gate.ts";

const setup = ["(app)", "onboarding"];
const recovery = ["(app)", "devices", "[deviceId]", "recovery"];

test("a link straight into setup asks for the terms first", () => {
  for (const segments of [setup, recovery, ["(app)", "(tabs)"]]) assert.equal(asksForTerms({ isRequired: true, segments, wasIn: false }), true);
});

test("new terms don't interrupt a setup that is under way, and nothing else waits", () => {
  for (const segments of [setup, recovery]) assert.equal(asksForTerms({ isRequired: true, segments, wasIn: true }), false);
  assert.equal(asksForTerms({ isRequired: true, segments: ["(app)", "(tabs)"], wasIn: true }), true);
  assert.equal(asksForTerms({ isRequired: false, segments: setup, wasIn: false }), false);
});

test("the terms page never shows a server's own text, and keeps what AddOne says", () => {
  assert.equal(plainAuthError('new row violates row-level security policy for table "x"', "Try again."), "Try again.");
  assert.match(plainAuthError("Network request failed", "Try again."), /Check your internet/);
  const gone = "Your account was removed. Sign in again to continue.";
  assert.equal(plainAuthError(gone, "Try again."), gone);
});
