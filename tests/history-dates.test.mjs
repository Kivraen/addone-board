import assert from "node:assert/strict";
import test from "node:test";

import { columnRange, shortDate, spokenDate } from "../lib/history-dates.ts";

const week = (first) => Array.from({ length: 7 }, (_, day) => new Date(Date.parse(`${first}T00:00:00Z`) + day * 864e5).toISOString().slice(0, 10));

test("a week is named by its first and last day, with the year it ends in", () => {
  assert.equal(columnRange(week("2026-12-21")), "Dec 21 – Dec 27, 2026");
  assert.equal(columnRange(week("2026-12-28")), "Dec 28 – Jan 3, 2027");
});

test("cells without a day are left out, and a board without dates has no range", () => {
  assert.equal(columnRange([null, "2026-12-22", "2026-12-23", null]), "Dec 22 – Dec 23, 2026");
  assert.equal(columnRange([]), null);
  assert.equal(columnRange(undefined), null);
});

test("a day reads the same in every time zone", () => {
  const zone = process.env.TZ;
  try {
    for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      process.env.TZ = tz;
      assert.equal(shortDate("2026-12-21"), "Dec 21");
      assert.equal(spokenDate("2026-12-21"), "Monday, December 21");
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
