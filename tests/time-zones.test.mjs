import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { HEADER_PATH, headerFor, JSON_PATH, PLACES_PATH } from "../tools/time-zones/generate.mjs";
import { loadSetupModules } from "./setup-test-loader.mjs";

const table = JSON.parse(readFileSync(JSON_PATH, "utf8"));
const examples = JSON.parse(readFileSync(new URL("./fixtures/local-days.json", import.meta.url), "utf8"));

test("the board's zone table is the checked-in list", () => {
  assert.equal(readFileSync(HEADER_PATH, "utf8"), headerFor(table));
});

test("the board knows every zone a browser can report", () => {
  for (const zone of Intl.supportedValuesOf("timeZone")) assert.ok(table.zones[zone], zone);
});

test("the shared local-day examples hold for the app's own time zone data", async () => {
  const { cleanup, timezone } = await loadSetupModules();
  try {
    for (const example of examples) {
      const parts = timezone.getDeviceTimezoneDateParts(example.zone, new Date(example.utc));
      const pad = (value) => String(value).padStart(2, "0");
      const clock = `${pad(parts.hour)}:${pad(parts.minute)}`;
      assert.equal(`${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${clock}`, example.local, example.why);
      const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - (clock < example.reset ? 1 : 0)));
      assert.equal(day.toISOString().slice(0, 10), example.day, example.why);
    }
  } finally {
    await cleanup();
  }
});

test("the app offers and accepts only names in the board's table, and all of them", async () => {
  const names = [...readFileSync(PLACES_PATH, "utf8").matchAll(/^ {2}\[?"([^"]+)"/gm)].map(([, name]) => name);
  assert.deepEqual(names.sort(), Object.keys(table.zones).sort());
});

test("Berlin and London keep summer time on a board that knows them; an older board gets today's offset", async () => {
  const { cleanup, timezone } = await loadSetupModules();
  const winter = new Date("2026-12-24T12:00:00Z");
  const knows = (name) => Boolean(table.zones[name]);
  try {
    for (const [zone, label, offset] of [["Europe/Berlin", "Berlin", "UTC+01:00"], ["Europe/London", "London", "UTC+00:00"]]) {
      const known = timezone.resolvePhoneTimezoneForDevice(zone, winter, knows);
      assert.deepEqual([known.resolvedValue, known.label, known.usesFallback], [zone, label, false]);
      assert.equal(timezone.getDeviceTimezoneStatus(zone, { knows }).warning, null);
      assert.equal(timezone.resolvePhoneTimezoneForDevice(zone, winter).resolvedValue, offset);
      assert.equal(timezone.getDeviceTimezoneStatus(zone).kind, "unsupported-iana");
    }
    assert.equal(timezone.resolvePhoneTimezoneForDevice("Europe/Kiev", winter).resolvedValue, "Europe/Kyiv");
  } finally {
    await cleanup();
  }
});

test("a zone the phone has no rules for falls back to the phone's own time", async () => {
  const { cleanup, timezone } = await loadSetupModules();
  try {
    const now = new Date("2026-12-24T12:34:00Z");
    assert.deepEqual(timezone.deviceClock("Mars/Olympus")(now.getTime()), { hour: now.getHours(), minute: now.getMinutes() });
    assert.deepEqual(timezone.deviceClock("UTC+02:00")(now.getTime()), { hour: 14, minute: 34 });
  } finally {
    await cleanup();
  }
});
