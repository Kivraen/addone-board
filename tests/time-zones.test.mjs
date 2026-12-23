import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { HEADER_PATH, headerFor, JSON_PATH } from "../tools/time-zones/generate.mjs";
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
