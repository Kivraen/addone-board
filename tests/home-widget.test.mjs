// What the Home Screen widgets show, and what they say once the app has been closed for a while.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { loadBoardModeModules } from "./board-modes-loader.mjs";

const modules = await loadBoardModeModules();
test.after(() => modules.cleanup());
const { WIDGET_DAYS_AHEAD, widgetBoard, widgetsNext, widgetTimeline } = modules.homeWidget;
const { buildRuntimeBoardProjection } = modules.projection;
const { demoDevicesForCount } = modules.mockData;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// A Wednesday, 9:41 in Los Angeles.
const NOW = new Date("2026-12-16T17:41:00.000Z");

/** A connected board on NOW's day. `weeks` newest first; bit n is day n (Monday = 0). */
function board(overrides = {}, weeks = [0b011, 0b0011111, 0b0000001]) {
  const { snapshotAt = NOW, ...rest } = overrides;
  const base = { resetTime: "00:00", timezone: "America/Los_Angeles", weeklyTarget: 3, weekStart: "monday", ...rest };
  const days = Array.from({ length: 21 }, (_, week) => Array.from({ length: 7 }, (_, day) => Boolean((weeks[week] ?? 0) & (1 << day))));
  const projection = buildRuntimeBoardProjection({
    fallbackWeeklyTarget: base.weeklyTarget,
    now: snapshotAt,
    resetTime: base.resetTime,
    snapshot: { boardDays: days, currentWeekStart: "2026-12-14", todayRow: 2, weekTargets: null },
    timezone: base.timezone,
    weekStart: base.weekStart,
  });
  return {
    ...demoDevicesForCount(1)[0],
    habitStartedOnLocal: "2026-11-30",
    isLive: true,
    lastSeenAt: snapshotAt.toISOString(),
    lastSnapshotAt: snapshotAt.toISOString(),
    lastSyncAt: null,
    ...base,
    dateGrid: projection.dateGrid,
    days: projection.days,
    logicalToday: projection.logicalToday,
    today: projection.today,
    weekTargets: null,
    ...rest,
  };
}

const options = { link: "addone:///", now: NOW };
const at = (moments, date) => moments.filter((moment) => moment.date <= date).at(-1).content.boards[0];

test("shows the board as it is, with today open and no date", () => {
  const shown = widgetBoard(board(), NOW);
  assert.deepEqual(shown.rows.map((row) => row.slice(0, 3)), ["ddd", "ddo", "tdo", ".do", ".do", ".oo", ".oo", "ogm"]);
  assert.equal(shown.count, 2);
  assert.equal(shown.goal, 3);
  assert.equal(shown.doneToday, false);
  assert.equal(shown.asOf, undefined);
  assert.deepEqual(shown.week.labels, ["M", "T", "W", "T", "F", "S", "S", "Goal"]);
  assert.equal(shown.week.lights.slice(0, 3), "ddt");
});

test("an open day says from when it is after an hour, a done day doesn't need to", () => {
  const open = widgetTimeline([board()], options);
  assert.equal(at(open, new Date(NOW.getTime() + 59 * MINUTE)).asOf, undefined);
  assert.equal(at(open, new Date(NOW.getTime() + 61 * MINUTE)).asOf.long.startsWith("Updated "), true);

  const done = widgetTimeline([board({}, [0b111])], options);
  assert.equal(at(done, new Date(NOW.getTime() + 5 * HOUR)).asOf, undefined);
  assert.equal(at(done, new Date(NOW.getTime() + 5 * HOUR)).doneToday, true);
});

test("a board that is offline says at once from when it is", () => {
  const seen = new Date(NOW.getTime() - 3 * HOUR);
  const shown = widgetBoard(board({ isLive: false, lastSeenAt: seen.toISOString(), snapshotAt: seen }), NOW);
  assert.match(shown.asOf.long, /^Updated \d/);
});

test("the next day starts open at the board's own reset time and says it is from yesterday", () => {
  const moments = widgetTimeline([board({ resetTime: "03:00" }, [0b111])], options);
  // 3:00 in Los Angeles is 11:00 UTC.
  assert.equal(at(moments, new Date("2026-12-17T10:59:00.000Z")).doneToday, true);
  const next = at(moments, new Date("2026-12-17T11:01:00.000Z"));
  assert.equal(next.doneToday, false);
  assert.equal(next.asOf.long, "Updated yesterday");
  assert.equal(next.week.lights.slice(0, 5), "dddt.");
  assert.equal(next.count, 3);
});

test("days without news are not shown as missed, and neither is their week", () => {
  const moments = widgetTimeline([board()], options);
  const saturday = at(moments, new Date("2026-12-19T20:00:00.000Z"));
  assert.equal(saturday.week.lights.slice(0, 7), "ddouut.");
  assert.equal(saturday.asOf.long, "Updated Wednesday");

  const monday = at(moments, new Date("2026-12-21T20:00:00.000Z"));
  assert.equal(monday.rows[0][0], "t");
  assert.equal(monday.rows[7][1], "o", "two of three days are known, the rest is not");
  assert.equal(monday.rows[7][3], "m", "a week that is known stays missed");
  assert.equal(monday.count, 0);
});

test("a week that reached its goal before the silence stays at its goal", () => {
  const moments = widgetTimeline([board({}, [0b111])], options);
  assert.equal(at(moments, new Date("2026-12-21T20:00:00.000Z")).rows[7][1], "g");
});

test("after a week the widget keeps its date and stops moving on", () => {
  const moments = widgetTimeline([board()], options);
  const last = moments.at(-1);
  assert.equal(last.content.boards[0].asOf.long, "Updated Dec 16");
  assert.ok(last.date.getTime() - NOW.getTime() <= WIDGET_DAYS_AHEAD * 24 * HOUR);
  assert.ok(moments.length <= WIDGET_DAYS_AHEAD + 2);
});

test("the day starts right across a change of the clock", () => {
  // Summer time starts on March 14, 2027 in Los Angeles.
  const now = new Date("2027-03-12T20:00:00.000Z");
  const device = { ...board(), logicalToday: "2027-03-12" };
  const starts = widgetTimeline([device], { ...options, now }).map((moment) => moment.date.toISOString());
  assert.ok(starts.includes("2027-03-14T08:00:00.000Z"));
  assert.ok(starts.includes("2027-03-15T07:00:00.000Z"));
  assert.ok(!starts.includes("2027-03-15T08:00:00.000Z"));
});

test("a day that starts inside the change of the clock is not left out", () => {
  const startsFrom = (now, logicalToday, resetTime) =>
    widgetTimeline([{ ...board({ resetTime }), logicalToday }], { ...options, now: new Date(now) }).map((moment) => moment.date.toISOString());
  // 2:30 doesn't exist on March 14, 2027 in Los Angeles: the clock jumps from 2:00 to 3:00, at 10:00 UTC.
  const spring = startsFrom("2027-03-12T20:00:00.000Z", "2027-03-12", "02:30");
  assert.ok(spring.includes("2027-03-13T10:30:00.000Z"));
  assert.ok(spring.includes("2027-03-14T10:00:00.000Z"));
  assert.ok(spring.includes("2027-03-15T09:30:00.000Z"));
  // And back on November 7.
  const autumn = startsFrom("2027-11-05T20:00:00.000Z", "2027-11-05", "02:30");
  assert.ok(autumn.includes("2027-11-07T10:30:00.000Z"));
  assert.ok(autumn.includes("2027-11-08T10:30:00.000Z"));
});

test("a connected board on an old list without a connection is as old as its last word", () => {
  const seen = new Date(NOW.getTime() - 3 * HOUR);
  const shown = widgetBoard(board({ isLive: true, lastSeenAt: seen.toISOString(), snapshotAt: seen }), NOW);
  assert.match(shown.asOf.long, /^Updated \d/);
});

test("a board without a goal shows its streak and the last eight days", () => {
  const simple = demoDevicesForCount(2)[1];
  const shown = widgetBoard(simple, NOW, null);
  assert.equal(shown.goal, undefined);
  assert.equal(shown.count, 9);
  assert.equal(shown.week.lights, "dddddddt");
  assert.equal(shown.week.labels.length, 8);
  assert.ok(shown.rows[7].includes("d"), "row 8 holds days");
});

test("the accent is the app's accent for this board (lib/accent.ts)", () => {
  assert.equal(widgetBoard(board({ paletteId: "classic" }), NOW).accent, "#F9F9F9");
  assert.equal(widgetBoard(board({ paletteId: "amber" }), NOW).accent, "#3FBCFF");
});

test("a missed week in black stays dark, as on the board", () => {
  const shown = widgetBoard(board({ paletteId: "amber" }), NOW);
  assert.equal(shown.rows.join("").includes("m"), false);
});

test("the Board widget gets the color the case was printed in, and nothing for speckled white", () => {
  const shown = (caseColor) => widgetTimeline([board({ caseColor })], options)[0].content.boards[0];
  assert.equal(shown("#5AA9A3").caseColor, "#5AA9A3");
  assert.equal("caseColor" in shown(null), false);
});

test("the sample boards never move on or get a date", () => {
  const moments = widgetTimeline(demoDevicesForCount(3), { ...options, sample: true });
  assert.equal(moments.length, 1);
  assert.deepEqual(moments[0].content.boards.map((entry) => entry.asOf), [undefined, undefined, undefined]);
});

test("nothing handed to iOS is null or undefined: its store refuses the whole widget then", () => {
  const check = (value, path) => {
    assert.ok(value !== null && value !== undefined, path);
    if (typeof value === "object" && !(value instanceof Date)) Object.entries(value).forEach(([key, child]) => check(child, `${path}.${key}`));
  };
  check(widgetTimeline([board(), board({}, [0b111])], options), "timeline");
  check(widgetTimeline(demoDevicesForCount(3), { ...options, sample: true }), "sample");
  check(widgetTimeline([board({ customPalette: { dayOn: null, weekFail: undefined, weekSuccess: "#00FF00" } })], options), "null color");
  check(widgetTimeline([board({ isLive: false, lastSeenAt: null, lastSnapshotAt: null })], options), "never heard");
});

test("the widgets never keep the boards of someone else", () => {
  const start = { hasLoaded: false, keptOwner: "a", mode: "cloud", owner: "a", status: "signedIn" };
  assert.equal(widgetsNext(start), "leave", "the same person, before the list is here");
  assert.equal(widgetsNext({ ...start, owner: "b" }), "empty", "someone else, before their list is here");
  assert.equal(widgetsNext({ ...start, hasLoaded: true, owner: "b" }), "boards");
  assert.equal(widgetsNext({ ...start, owner: "", status: "loading" }), "leave", "the sign-in is still being read");
  assert.equal(widgetsNext({ ...start, keptOwner: undefined, owner: "b" }), "leave", "nobody knows yet whose they are");
  assert.equal(widgetsNext({ ...start, owner: "", status: "signedOut" }), "empty");
});

test("signed out leaves no boards behind", () => {
  const moments = widgetTimeline([], options);
  assert.equal(moments.length, 1);
  assert.deepEqual(moments[0].content.boards, []);
});

test("every widget in the app settings exists in the code", async () => {
  const [settings, code] = await Promise.all(
    ["../app.config.js", "../widgets/addone-widgets.tsx"].map((file) => readFile(new URL(file, import.meta.url), "utf8")),
  );
  const listed = [...settings.matchAll(/widget\("(\w+)"/g)].map((match) => match[1]);
  const made = [...code.matchAll(/createWidget<[^>]+>\("(\w+)"/g)].map((match) => match[1]);
  assert.equal(listed.length, 4);
  assert.deepEqual(listed, made);
});

const AUTOMATIC = ["#FF3296", "#FF9632", "#C8FF32", "#32FFC8"];
const friend = (name, color, extra = {}) => ({ boardId: "board-1", color: AUTOMATIC[color], day: "2026-12-16", name, userId: name, ...extra });
const withFriends = (friends) => ({ ...options, friends: { cheers: [], nudges: [], ...friends } });

test("a nudge shows on the open day, by first name, and leaves with the check-in and with the day", () => {
  const nudges = [friend("Sam Lee", 0)];
  const open = widgetTimeline([board({ boardId: "board-1" })], withFriends({ nudges }));
  assert.deepEqual(at(open, NOW).friends, { at: { col: 0, row: 2 }, colors: ["#FF3296"], kind: "nudge", text: "Sam nudged you" });
  assert.equal(at(open, new Date("2026-12-17T09:00:00.000Z")).friends, undefined, "the next day");
  assert.equal(widgetBoard(board({ boardId: "board-1" }, [0b111]), NOW, NOW, { friends: { cheers: [], nudges } }).friends, undefined, "done");
  assert.equal(widgetBoard(board({ boardId: "board-2" }), NOW, NOW, { friends: { cheers: [], nudges } }).friends, undefined, "another board");
});

test("a cheer shows on the done day, several friends are counted once each, the newest color first", () => {
  const cheers = [friend("Sam Lee", 2), friend("Mia", 1, { boardId: null }), friend("Sam Lee", 2, { boardId: null }), friend("Noah", 3), friend("Ada", 0), friend("Old", 0, { day: "2026-12-15" })];
  const shown = (weeks, list) => widgetBoard(board({ boardId: "board-1" }, weeks), NOW, NOW, { friends: { cheers: list, nudges: [] } }).friends;
  assert.deepEqual(shown([0b111], cheers), { at: { col: 0, row: 2 }, colors: ["#C8FF32", "#FF9632", "#32FFC8"], kind: "cheer", text: "4 friends cheered" });
  assert.equal(shown([0b111], cheers.slice(0, 1)).text, "Sam cheered you");
  assert.equal(shown([0b011], cheers), undefined, "not before today is done");
});

test("the time is the phone's, also where this runs somewhere else", () => {
  const seen = new Date(NOW.getTime() - 3 * HOUR);
  const offline = board({ isLive: false, lastSeenAt: seen.toISOString(), snapshotAt: seen });
  assert.equal(widgetBoard(offline, NOW, NOW, { timezone: "Asia/Tokyo" }).asOf.short.replace("\u202f", " "), "11:41 PM");
});

test("the address for the server goes along with every moment", () => {
  const server = { at: 1, key: "k", url: "https://example.com" };
  const moments = widgetTimeline([board()], { ...options, server });
  assert.ok(moments.length > 1 && moments.every(({ content }) => content.server === server));
  assert.ok(widgetTimeline([board()], options).every(({ content }) => !("server" in content)));
});
