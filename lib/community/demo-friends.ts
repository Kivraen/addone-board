// The three friends of the sample data, as their boards stand under Following.
// Their own pages show the same boards (store/community-demo-store.ts).

import {
  DEFAULT_CELEBRATION_DWELL_SECONDS,
  DEFAULT_CELEBRATION_TRANSITION,
  DEFAULT_CELEBRATION_TRANSITION_SPEED,
} from "@/lib/celebration-transitions";
import type { SharedBoard } from "@/types/addone";

import { demoAvatarUrl } from "./demo-avatars";
import { demoDay } from "./demo-day";

// Linear-congruential generator. Deterministic from a seed — stable
// across app launches — but visually random. Used below to give each
// demo friend a unique, natural-looking week pattern instead of the
// repetitive Mon/Wed/Fri-first fill the earlier code produced.
function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function weekFilledSequential(count: number): boolean[] {
  // CURRENT-week fill: strictly sequential Mon → Sun so nothing lands
  // past today.dayIndex. The stat strip counts Mon/Tue/Wed if today is
  // Thursday — not Mon/Wed/Fri.
  const days = Array<boolean>(7).fill(false);
  const clamped = Math.max(0, Math.min(7, count));
  for (let i = 0; i < clamped; i++) {
    days[i] = true;
  }
  return days;
}

interface BoardDensityProfile {
  seed: number;
  weeklyTarget: number;
  // How many weeks ago the habit started. Determines the board span:
  // cols 1..habitStartedWeeksAgo carry past-week data; cols beyond are
  // pre-habit and read as "untouched" (no fail indicator) because their
  // dateGrid entries are < habitStartedOnLocal and buildBoardCells
  // skips them.
  habitStartedWeeksAgo: number;
  // Probability (0..1) a given past week is a "miss" (below target).
  missProbability: number;
  // On hit weeks, how many days above target the fill can reach.
  // 0 = exactly target, 1 = target or target+1, etc.
  aboveTargetStretch: number;
  currentWeekFilled: number;
}

function generateBoardDays(profile: BoardDensityProfile): boolean[][] {
  // Board-rendering convention (lib/board.ts:67 buildBoardCells):
  //   col === today.weekIndex  → current week, first (today.dayIndex+1)
  //                               rows visible
  //   col  >  today.weekIndex  → past week, full 7-row reveal
  //   col  <  today.weekIndex  → future week, invisible
  // With today.weekIndex = 0, days[0] = current week; days[1..N] = past
  // weeks (most-recent first); days[N+1..20] stays empty.
  const rng = seededRandom(profile.seed);
  const rows: boolean[][] = [];
  rows.push(weekFilledSequential(profile.currentWeekFilled));

  for (let w = 0; w < profile.habitStartedWeeksAgo; w++) {
    const isMiss = rng() < profile.missProbability;
    let count: number;
    if (isMiss) {
      // 1..target-1 days. Leave at least one so the miss week reads as
      // "had an off week" instead of "never even tried".
      const span = Math.max(1, profile.weeklyTarget - 1);
      count = 1 + Math.floor(rng() * span);
    } else {
      // target..target+stretch, capped at 7.
      count = profile.weeklyTarget + Math.floor(rng() * (profile.aboveTargetStretch + 1));
      count = Math.min(count, 7);
    }

    // Fisher-Yates shuffle day indices so WHICH days are filled varies
    // per week (not always Mon first).
    const order = [0, 1, 2, 3, 4, 5, 6];
    for (let i = 6; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }

    const row = Array<boolean>(7).fill(false);
    for (let k = 0; k < count; k++) {
      row[order[k]] = true;
    }
    rows.push(row);
  }

  while (rows.length < 21) {
    rows.push(Array<boolean>(7).fill(false));
  }
  return rows;
}

function countDaysFilled(rows: boolean[][]): number {
  return rows.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
}

function countSuccessfulWeeks(rows: boolean[][], weeklyTarget: number, startIndex: number, endIndex: number): number {
  let count = 0;
  for (let i = startIndex; i < endIndex && i < rows.length; i++) {
    const hits = rows[i].filter(Boolean).length;
    if (hits >= weeklyTarget) count += 1;
  }
  return count;
}

function isoDateAddDays(baseIso: string, offsetDays: number): string {
  const base = new Date(`${baseIso}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + offsetDays);
  return base.toISOString().slice(0, 10);
}

// Build the 21×7 grid of YYYY-MM-DD strings the shared-board rendering
// uses for its "is this cell in the habit era?" skip check. Layout matches
// buildBoardCells' convention: col 0 = current week, col N = N weeks ago.
// Row 0 = Monday, row 6 = Sunday (day indices 0..6).
function buildDateGrid(todayLocal: string, todayDayIndex: number): string[][] {
  const grid: string[][] = [];
  for (let col = 0; col < 21; col++) {
    const colDates: string[] = [];
    for (let row = 0; row < 7; row++) {
      // Offset from today: current-week Monday is at (0, 0) meaning
      // offset = -today.dayIndex. Move forward (row - today.dayIndex)
      // within the week, back (col * 7) for earlier weeks.
      const offset = row - todayDayIndex - col * 7;
      colDates.push(isoDateAddDays(todayLocal, offset));
    }
    grid.push(colDates);
  }
  return grid;
}

export function demoSharedBoards(): SharedBoard[] {
  // Three seeded friends so the demo, App Review's reviewer preview included,
  // renders a full Friends tab instead of a lonely single
  // card. Each friend carries a different habit, palette, and a densely
  // populated multi-week history (≈65–70% fill, mostly-successful
  // weeks, one "off" week each) so screenshots look like real social
  // data instead of a fresh board.
  //
  // The pictures are generated and part of the app (lib/community/demo-avatars.ts),
  // so the sample data loads nothing from other hosts and shows no real people.
  // As in the heading of the week.
  const today = demoDay();
  const nowIso = new Date().toISOString();

  // Three density profiles. Seeds are arbitrary stable integers so the
  // same boards render every launch (important for reproducible
  // screenshots + reviewer-preview). Densities deliberately DIFFER so
  // the three cards read as distinct lives — one consistent, one
  // moderate, one in ramp-up — rather than three identical boards with
  // the name swapped.
  const morganProfile: BoardDensityProfile = {
    // Moderate consistency, mid-length history. Target 4, started 10
    // weeks ago → cols 11..20 are pre-habit on her board (untouched).
    seed: 0x4D4F5247, // "MORG"
    weeklyTarget: 4,
    habitStartedWeeksAgo: 10,
    missProbability: 0.22,
    aboveTargetStretch: 1,
    currentWeekFilled: 3,
  };
  const jordanProfile: BoardDensityProfile = {
    // The committed one, longest history. Target 5, started 14 weeks
    // ago → cols 15..20 pre-habit. Rarely misses, often above target.
    seed: 0x4A4F5244, // "JORD"
    weeklyTarget: 5,
    habitStartedWeeksAgo: 14,
    missProbability: 0.08,
    aboveTargetStretch: 1,
    currentWeekFilled: 4,
  };
  const emilyProfile: BoardDensityProfile = {
    // Newest to her habit, shortest history. Target 3, started 6 weeks
    // ago → cols 7..20 pre-habit. Misses more often, rarely exceeds.
    seed: 0x454D494C, // "EMIL"
    weeklyTarget: 3,
    habitStartedWeeksAgo: 6,
    missProbability: 0.30,
    aboveTargetStretch: 1,
    currentWeekFilled: 2,
  };

  // Any day of the week: Jordan has done today, Morgan and Emily not yet.
  const todayDayIndex = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  morganProfile.currentWeekFilled = Math.min(morganProfile.currentWeekFilled, todayDayIndex);
  emilyProfile.currentWeekFilled = Math.min(emilyProfile.currentWeekFilled, todayDayIndex);
  const morganDays = generateBoardDays(morganProfile);
  const jordanDays = generateBoardDays(jordanProfile);
  jordanDays[0] = jordanDays[0].map((isLit, day) => day === todayDayIndex || (isLit && day < todayDayIndex));
  const emilyDays = generateBoardDays(emilyProfile);

  const dateGrid = buildDateGrid(today, todayDayIndex);

  // habitStartedOnLocal anchors the per-friend "era". buildBoardCells
  // skips (row, col) cells whose dateGrid[col][row] is older than this,
  // so pre-habit columns never render a weekFail indicator — they read
  // as untouched background, which is exactly what the owner asked for.
  const morganHabitStart = isoDateAddDays(today, -todayDayIndex - morganProfile.habitStartedWeeksAgo * 7);
  const jordanHabitStart = isoDateAddDays(today, -todayDayIndex - jordanProfile.habitStartedWeeksAgo * 7);
  const emilyHabitStart = isoDateAddDays(today, -todayDayIndex - emilyProfile.habitStartedWeeksAgo * 7);

  const boards: SharedBoard[] = [
    {
      celebrationEnabled: true,
      celebrationDwellSeconds: DEFAULT_CELEBRATION_DWELL_SECONDS,
      celebrationTransition: DEFAULT_CELEBRATION_TRANSITION,
      celebrationTransitionSpeed: DEFAULT_CELEBRATION_TRANSITION_SPEED,
      customPalette: {},
      id: "demo-shared-board-1",
      viewerMembershipId: "demo-viewer-membership-1",
      source: "legacy",
      boardId: "board-morgan-1",
      ownerUserId: "demo-morgan",
      ownerName: "Morgan Lee",
      ownerAvatarUrl: demoAvatarUrl("demo-morgan"),
      habitName: "Morning Stretch",
      habitStartedOnLocal: morganHabitStart,
      syncState: "online",
      lastSnapshotAt: nowIso,
      recordedDaysTotal: countDaysFilled(morganDays),
      successfulWeeksTotal: countSuccessfulWeeks(morganDays, morganProfile.weeklyTarget, 1, 1 + morganProfile.habitStartedWeeksAgo),
      weeklyTarget: morganProfile.weeklyTarget,
      weekTargets: null,
      paletteId: "amber",
      days: morganDays,
      dateGrid: dateGrid,
      logicalToday: today,
      today: {
        weekIndex: 0,
        dayIndex: todayDayIndex,
      },
    },
    {
      celebrationEnabled: true,
      celebrationDwellSeconds: DEFAULT_CELEBRATION_DWELL_SECONDS,
      celebrationTransition: DEFAULT_CELEBRATION_TRANSITION,
      celebrationTransitionSpeed: DEFAULT_CELEBRATION_TRANSITION_SPEED,
      customPalette: {},
      id: "demo-shared-board-2",
      viewerMembershipId: "demo-viewer-membership-2",
      source: "legacy",
      boardId: "board-jordan-1",
      ownerUserId: "demo-jordan",
      ownerName: "Jordan Park",
      ownerAvatarUrl: demoAvatarUrl("demo-jordan"),
      habitName: "Evening Run",
      habitStartedOnLocal: jordanHabitStart,
      syncState: "online",
      lastSnapshotAt: nowIso,
      recordedDaysTotal: countDaysFilled(jordanDays),
      successfulWeeksTotal: countSuccessfulWeeks(jordanDays, jordanProfile.weeklyTarget, 1, 1 + jordanProfile.habitStartedWeeksAgo),
      weeklyTarget: jordanProfile.weeklyTarget,
      weekTargets: null,
      paletteId: "ice",
      days: jordanDays,
      dateGrid: dateGrid,
      logicalToday: today,
      today: {
        weekIndex: 0,
        dayIndex: todayDayIndex,
      },
    },
    {
      celebrationEnabled: true,
      celebrationDwellSeconds: DEFAULT_CELEBRATION_DWELL_SECONDS,
      celebrationTransition: DEFAULT_CELEBRATION_TRANSITION,
      celebrationTransitionSpeed: DEFAULT_CELEBRATION_TRANSITION_SPEED,
      customPalette: {},
      id: "demo-shared-board-3",
      viewerMembershipId: "demo-viewer-membership-3",
      source: "legacy",
      boardId: "board-emily-1",
      ownerUserId: "demo-emily",
      ownerName: "Emily Chen",
      ownerAvatarUrl: demoAvatarUrl("demo-emily"),
      habitName: "Read 10 pages",
      habitStartedOnLocal: emilyHabitStart,
      syncState: "online",
      lastSnapshotAt: nowIso,
      recordedDaysTotal: countDaysFilled(emilyDays),
      successfulWeeksTotal: countSuccessfulWeeks(emilyDays, emilyProfile.weeklyTarget, 1, 1 + emilyProfile.habitStartedWeeksAgo),
      weeklyTarget: emilyProfile.weeklyTarget,
      weekTargets: null,
      paletteId: "rose",
      days: emilyDays,
      dateGrid: dateGrid,
      logicalToday: today,
      today: {
        weekIndex: 0,
        dayIndex: todayDayIndex,
      },
    },
  ];
  // These are the demo's share-code friends (lib/community/demo-community.ts
  // marks the same three follows "legacy", with these board ids, so a board
  // never shows twice). Community follows come from the community list.
  return boards;
}
