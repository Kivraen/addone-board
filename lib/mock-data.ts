import { MAX_OWNED_BOARDS } from "@/lib/owned-boards";
import { AddOneDevice } from "@/types/addone";

/** This week (Monday first) and the 20 before it, by the clock of the phone or computer. */
function sampleDates(now: Date) {
  const dayIndex = (now.getDay() + 6) % 7;
  return {
    dayIndex,
    dateGrid: Array.from({ length: 21 }, (_, week) =>
      Array.from({ length: 7 }, (_, day) =>
        new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - dayIndex - week * 7 + day)).toISOString().slice(0, 10),
      ),
    ),
  };
}

function popcount(bits: number) {
  let count = 0;
  for (let value = bits; value; value >>= 1) count += value & 1;
  return count;
}

type DemoBoard = {
  id: string;
  name: string;
  dailyMinimum: string;
  paletteId: string;
  weeklyTarget: number;
  /** One number per week, newest first; bit n is day n (Monday = 0). */
  weeks: number[];
  /** Weeks of history since the habit started (the oldest week shown). */
  habitWeeks: number;
  ownedDaysAgo: number;
  live?: boolean;
};

function demoDevice(board: DemoBoard, now: Date): AddOneDevice {
  const { dateGrid, dayIndex } = sampleDates(now);
  const habitWeeks = Math.min(board.habitWeeks, board.weeks.length);
  const weeks = board.weeks.map((bits, week) => {
    if (week >= habitWeeks) return 0;
    // Today is still open, and the days after it have not come yet.
    return week === 0 ? bits & ((1 << dayIndex) - 1) : bits;
  });
  const live = board.live !== false;
  return {
    accountRemovalDeadlineAt: null,
    accountRemovalMode: null,
    accountRemovalRequestedAt: null,
    accountRemovalState: "active",
    boardId: `board-${board.id}`,
    dailyMinimum: board.dailyMinimum,
    id: board.id,
    isLive: live,
    lastSnapshotAt: new Date(Date.now() - (live ? 0 : 3 * 60 * 60_000)).toISOString(),
    habitStartedOnLocal: dateGrid[habitWeeks - 1][0],
    historyEraStartedAt: new Date(Date.now() - board.ownedDaysAgo * 24 * 60 * 60_000).toISOString(),
    recordedDaysTotal: weeks.reduce((sum, bits) => sum + popcount(bits), 0),
    name: board.name,
    ownedSince: new Date(Date.now() - board.ownedDaysAgo * 24 * 60 * 60_000).toISOString(),
    ownerName: "Alex",
    recoveryState: "ready",
    runtimeRevision: 42,
    successfulWeeksTotal: weeks.filter((bits) => popcount(bits) >= board.weeklyTarget).length,
    syncState: live ? "online" : "offline",
    weeklyTarget: board.weeklyTarget,
    weekTargets: null,
    weekStart: "monday",
    timezone: "America/Los_Angeles",
    resetTime: "00:00",
    nextResetLabel: "Resets at midnight",
    paletteId: board.paletteId,
    rewardEnabled: false,
    rewardType: "paint",
    rewardTrigger: "daily",
    brightness: 78,
    autoBrightness: true,
    reminderEnabled: true,
    reminderTime: "19:30",
    firmwareVersion: "1.0.0",
    logicalToday: dateGrid[0][dayIndex],
    isProjectedBeyondSnapshot: false,
    needsSnapshotRefresh: false,
    today: {
      weekIndex: 0,
      dayIndex,
    },
    dateGrid,
    days: weeks.map(bits=>Array.from({length:7},(_,day)=>!!(bits & (1<<day)))),
  };
}

// The first board is the one demo mode and the App Review preview have always shown.
const demoBoards: DemoBoard[] = [
  {
    id: "studio-01",
    name: "Morning Stretch",
    dailyMinimum: "15 minutes of stretching",
    paletteId: "classic",
    weeklyTarget: 3,
    weeks: [37,50,69,41,11,53,42,76,37,41,23,42,11,98,85,10,41,0,0,0,0],
    habitWeeks: 17,
    ownedDaysAgo: 180,
  },
  {
    id: "studio-02",
    name: "Read",
    dailyMinimum: "20 pages",
    paletteId: "ice",
    weeklyTarget: 5,
    weeks: [15,95,63,126,31,79,62,111,31,0,0,0,0,0,0,0,0,0,0,0,0],
    habitWeeks: 9,
    ownedDaysAgo: 64,
  },
  {
    id: "studio-03",
    name: "Guitar practice",
    dailyMinimum: "One song, start to finish",
    paletteId: "amber",
    weeklyTarget: 2,
    weeks: [1,18,9,36,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    habitWeeks: 4,
    ownedDaysAgo: 30,
    live: false,
  },
  {
    id: "studio-04",
    name: "Evening walk",
    dailyMinimum: "Around the block",
    paletteId: "rose",
    weeklyTarget: 4,
    weeks: [15,85,30,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    habitWeeks: 3,
    ownedDaysAgo: 18,
  },
  {
    id: "studio-05",
    name: "Journal",
    dailyMinimum: "Three lines",
    paletteId: "classic",
    weeklyTarget: 6,
    weeks: [63,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    habitWeeks: 1,
    ownedDaysAgo: 3,
  },
];

export const initialDevices: AddOneDevice[] = [demoDevice(demoBoards[0], new Date())];

function shiftDate(localDate: string, offset: number) {
  const date = new Date(`${localDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

// The Simple demo: one pixel per day for 131 days (anchor to today), most days logged,
// a 9-day streak up to yesterday and today still open. The board's day log carries
// every day; the 21x7 grid carries the last 147 as the snapshot does.
const SIMPLE_DEMO_DAYS = 131;

function simpleDemoDayDone(daysAgo: number) {
  if (daysAgo === 0 || daysAgo === 10) return false;
  if (daysAgo < 10) return true;
  return (daysAgo * 7 + 3) % 10 < 7;
}

/** A demo board turned Simple: same days, no goal, an anchor at the era start, the day log filled in. */
function simpleDemoDevice(device: AddOneDevice): AddOneDevice {
  const today = device.logicalToday;
  const anchorDate = shiftDate(today, -(SIMPLE_DEMO_DAYS - 1));
  const dayLog: Record<string, boolean> = {};
  for (let daysAgo = 0; daysAgo < SIMPLE_DEMO_DAYS; daysAgo += 1) {
    dayLog[shiftDate(today, -daysAgo)] = simpleDemoDayDone(daysAgo);
  }

  const grid = device.dateGrid ?? [];
  const days = grid.map((week) => week.map((localDate) => localDate >= anchorDate && localDate <= today && Boolean(dayLog[localDate])));
  return {
    ...device,
    anchorDate,
    boardMode: "simple",
    dayLog,
    days,
    habitStartedOnLocal: anchorDate,
    recipeCaps: 1,
    recordedDaysTotal: Object.values(dayLog).filter(Boolean).length,
    successfulWeeksTotal: 0,
    weekTargets: Array.from({ length: grid.length }, () => 0),
  };
}

/**
 * The first `count` demo boards (0 to MAX_OWNED_BOARDS; 0 is someone without a board). With more than one, the second
 * board is Simple; the single default board stays the Goal sample App Review has seen.
 */
export function demoDevicesForCount(count: number, now = new Date()): AddOneDevice[] {
  const clamped = Math.max(0, Math.min(MAX_OWNED_BOARDS, Math.floor(count)));
  return demoBoards
    .slice(0, clamped)
    .map((board) => demoDevice(board, now))
    .map((device, index) => (clamped > 1 && index === 1 ? simpleDemoDevice(device) : { ...device, recipeCaps: 1 }))
    .map((device) => ({ ...device, animationCaps: 1, artCaps: 1 }));
}

/** A habit started in the app in demo mode: no days yet, no board. */
export function demoAppHabit(habit: { dailyMinimum: string; habitName: string; weeklyTarget: number | null }, now = new Date()): AddOneDevice {
  const device: AddOneDevice = {
    ...demoDevice(
      { dailyMinimum: habit.dailyMinimum, habitWeeks: 1, id: "app-habit", name: habit.habitName, ownedDaysAgo: 0, paletteId: "classic", weeklyTarget: habit.weeklyTarget ?? 5, weeks: Array.from({ length: 21 }, () => 0) },
      now,
    ),
    // No new animations and no art, as for a real one: those play on a board.
    inApp: true,
    knowsTimeZones: true,
    recipeCaps: 1,
  };
  return { ...device, habitStartedOnLocal: device.logicalToday };
}

/**
 * How many boards demo mode shows. One by default (the demo and the App Review preview stay as
 * they were). `EXPO_PUBLIC_DEMO_BOARD_COUNT` sets another number at build time, and in a web
 * build `?demoBoards=3` in the address overrides it, so one export can show every case. 0 starts
 * without a board.
 */
export function resolveDemoBoardCount(input: { env?: string | null; search?: string | null }): number {
  const fromSearch = input.search ? /(?:^|[?&])demoBoards=(\d+)/.exec(input.search)?.[1] : undefined;
  const raw = Number.parseInt(fromSearch ?? input.env ?? "", 10);
  if (!Number.isFinite(raw)) {
    return 1;
  }

  return Math.max(0, Math.min(MAX_OWNED_BOARDS, raw));
}
