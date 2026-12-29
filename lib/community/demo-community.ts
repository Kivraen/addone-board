// A small fake community for demo mode (no Supabase env): people with public
// and by-request boards, a pending request each way, a follower, a blocked
// person. Pure data and a seeded grid generator; store/community-demo-store.ts
// holds the live copy.
//
// Morgan, Jordan and Emily are the friends of demo-friends.ts. The store
// (store/community-demo-store.ts) puts their boards and everyone's pictures in.

import type { BoardVisibility, CommunityMemberStatus, ReportReason } from "./types";

export interface DemoBoard {
  boardId: string;
  habitName: string;
  paletteId: string;
  weeklyTarget: number;
  visibility: BoardVisibility;
  days: boolean[][];
  todayRow: number;
  currentWeekStart: string;
  /** Simple boards carry a recipe, an anchor and a day log; Goal boards none. */
  mode: "simple" | "goal";
  anchorDate: string | null;
  dayLog: unknown;
  lastActivityAt: string;
  isNew?: boolean;
}

export interface DemoPerson {
  userId: string;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  status: CommunityMemberStatus;
  boards: DemoBoard[];
}

export interface DemoFollow {
  boardId: string;
  ownerUserId: string;
  source: "legacy" | "community";
  flashEnabled: boolean;
  /** The follower's flash style (set_follow_flash); absent means the defaults. */
  flashTransition?: string;
  flashTransitionSpeed?: string;
  flashDwellSeconds?: number;
  since: string;
  /** Picked: later boards of this person stay out. */
  chosen?: boolean;
}

export interface DemoCommunityState {
  me: {
    joined: boolean;
    joinedAt: string | null;
    status: CommunityMemberStatus;
    handle: string | null;
    displayName: string | null;
    handleChangedAt: string | null;
    /** The answer to "show my boards to everyone?"; null when not asked yet. */
    boardsShown: boolean | null;
  };
  people: DemoPerson[];
  /** Boards I follow. */
  follows: DemoFollow[];
  /** People who follow my boards (board id = my device id in demo). */
  followers: { followerUserId: string; boardId: string; source: "legacy" | "community"; since: string }[];
  blocked: { userId: string; blockedAt: string }[];
  /** My boards' visibility, by device id. */
  myBoardVisibility: Record<string, BoardVisibility>;
  /** My boards' "play flashes on this board from people I follow", by device id (on unless turned off). */
  myBoardFlash: Record<string, boolean>;
  reports: { userId: string; reason: ReportReason; note: string | null }[];
  actionCount: number;
}

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** 21 weeks x 7 days, week 0 = this week up to todayRow, the habit `weeks` long. */
export function demoGrid(seed: number, weeks: number, target: number, todayRow: number) {
  const random = seeded(seed);
  const days: boolean[][] = [];
  for (let week = 0; week < 21; week += 1) {
    if (week > weeks) {
      days.push(Array<boolean>(7).fill(false));
      continue;
    }
    const visible = week === 0 ? todayRow + 1 : 7;
    const hit = random() > 0.2;
    const count = Math.min(visible, hit ? target + Math.floor(random() * 2) : Math.max(1, target - 1 - Math.floor(random() * 2)));
    const order = [0, 1, 2, 3, 4, 5, 6].slice(0, visible);
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const row = Array<boolean>(7).fill(false);
    for (const day of order.slice(0, count)) row[day] = true;
    days.push(row);
  }
  return days;
}

function hoursAgo(now: number, hours: number) {
  return new Date(now - hours * 3_600_000).toISOString();
}

/** Today in the device's own clock, as the board would have it: Monday-start week. */
function demoToday(now: number) {
  const date = new Date(now);
  const local = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const todayRow = (local.getUTCDay() + 6) % 7;
  const weekStart = new Date(local.getTime() - todayRow * 86_400_000).toISOString().slice(0, 10);
  return { todayRow, weekStart, today: local.toISOString().slice(0, 10) };
}

function addDays(localDate: string, offset: number) {
  return new Date(Date.parse(`${localDate}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
}

function board(
  now: number,
  boardId: string,
  habitName: string,
  paletteId: string,
  visibility: BoardVisibility,
  seed: number,
  weeks: number,
  target: number,
  activeHoursAgo: number,
): DemoBoard {
  const { todayRow, weekStart } = demoToday(now);
  return {
    boardId,
    habitName,
    paletteId,
    weeklyTarget: target,
    visibility,
    days: demoGrid(seed, weeks, target, todayRow),
    todayRow,
    currentWeekStart: weekStart,
    mode: "goal",
    anchorDate: null,
    dayLog: null,
    lastActivityAt: hoursAgo(now, activeHoursAgo),
  };
}

/** A Simple board: the same grid, plus an anchor and the dated day log the board sends. */
function simpleBoard(base: DemoBoard, eraDays: number): DemoBoard {
  const today = addDays(base.currentWeekStart, base.todayRow);
  const anchor = addDays(today, -(eraDays - 1));
  const days: Record<string, boolean> = {};
  base.days.forEach((week, weekIndex) =>
    week.forEach((done, dayIndex) => {
      const date = addDays(base.currentWeekStart, weekIndex * -7 + dayIndex);
      if (date >= anchor && date <= today) days[date] = done;
    }),
  );
  // The encoding of lib/board-recipe.ts encodeDayLog: bit i is day end - i.
  const n = 168;
  const bytes = new Array<number>(n / 8).fill(0);
  for (let i = 0; i < n; i += 1) {
    if (days[addDays(today, -i)]) bytes[Math.floor(i / 8)] |= 1 << (i % 8);
  }
  return {
    ...base,
    mode: "simple",
    anchorDate: anchor,
    dayLog: { end: today, n, bits: bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("") },
  };
}

export const DEMO_ME_USER_ID = "demo-user";

export function createDemoCommunity(options?: { joined?: boolean; status?: CommunityMemberStatus; now?: number }): DemoCommunityState {
  const now = options?.now ?? Date.now();
  const joined = options?.joined ?? false;
  const people: DemoPerson[] = [
    {
      userId: "demo-morgan",
      handle: "morganlee",
      displayName: "Morgan Lee",
      avatarUrl: null,
      status: "active",
      boards: [board(now, "board-morgan-1", "Morning Stretch", "amber", "public", 11, 10, 4, 1)],
    },
    {
      userId: "demo-jordan",
      handle: "jordanpark",
      displayName: "Jordan Park",
      avatarUrl: null,
      status: "active",
      boards: [board(now, "board-jordan-1", "Evening Run", "ice", "public", 22, 14, 5, 2)],
    },
    {
      userId: "demo-emily",
      handle: "emilychen",
      displayName: "Emily Chen",
      avatarUrl: null,
      status: "active",
      boards: [board(now, "board-emily-1", "Read 10 pages", "rose", "private", 33, 6, 3, 5)],
    },
    {
      userId: "demo-sam",
      handle: "samrivera",
      displayName: "Sam Rivera",
      avatarUrl: null,
      status: "active",
      boards: [
        simpleBoard(board(now, "board-sam-1", "Guitar practice", "rose", "public", 44, 18, 4, 3), 75),
        board(now, "board-sam-2", "Gym", "ice", "public", 46, 11, 3, 2),
      ],
    },
    {
      userId: "demo-maya",
      handle: "mayabrooks",
      displayName: "Maya Brooks",
      avatarUrl: null,
      status: "active",
      boards: [{ ...board(now, "board-maya-1", "Walk after lunch", "classic", "public", 12, -1, 3, 0.5), isNew: true }],
    },
    {
      userId: "demo-leo",
      handle: "leomartin",
      displayName: "Leo Martin",
      avatarUrl: null,
      status: "active",
      boards: [
        board(now, "board-leo-1", "Cold shower", "ice", "public", 55, 8, 5, 4),
        board(now, "board-leo-2", "No sugar", "classic", "public", 66, 12, 6, 9),
        board(now, "board-leo-3", "Read 20 pages", "rose", "public", 67, 15, 3, 10),
      ],
    },
    {
      userId: "demo-ines",
      handle: "inesgarcia",
      displayName: "Inés García",
      avatarUrl: null,
      status: "active",
      boards: [board(now, "board-ines-1", "Spanish lessons", "amber", "public", 77, 20, 3, 12)],
    },
    {
      userId: "demo-priya",
      handle: "priyashah",
      displayName: "Priya Shah",
      avatarUrl: null,
      status: "active",
      boards: [board(now, "board-priya-1", "Meditation", "classic", "public", 88, 9, 5, 6)],
    },
    {
      userId: "demo-nora",
      handle: "norakim",
      displayName: "Nora Kim",
      avatarUrl: null,
      status: "active",
      boards: [board(now, "board-nora-1", "Piano", "ice", "public", 99, 7, 4, 8)],
    },
    {
      userId: "demo-theo",
      handle: "theogrant",
      displayName: "Theo Grant",
      avatarUrl: null,
      status: "active",
      boards: [],
    },
    {
      userId: "demo-dana",
      handle: "danacole",
      displayName: "Dana Cole",
      avatarUrl: null,
      status: "active",
      boards: [],
    },
    {
      userId: "demo-riley",
      handle: "rileyhart",
      displayName: "Riley Hart",
      avatarUrl: null,
      status: "active",
      // Hidden from Everyone; seen by the people Riley follows.
      boards: [board(now, "board-riley-1", "Piano", "ice", "private", 99, 7, 4, 8)],
    },
    {
      userId: "demo-max",
      handle: "maxspam",
      displayName: "Max Spammer",
      avatarUrl: null,
      status: "active",
      boards: [board(now, "board-max-1", "Buy followers", "classic", "public", 111, 2, 7, 1)],
    },
  ];

  return {
    me: {
      joined,
      joinedAt: joined ? hoursAgo(now, 24 * 20) : null,
      status: options?.status ?? "active",
      handle: joined ? "avamoreno" : null,
      displayName: joined ? "Ava Moreno" : null,
      handleChangedAt: null,
      boardsShown: joined ? true : null,
    },
    people,
    follows: [
      // Share-code friends from before the community: flash on, as today.
      { boardId: "board-morgan-1", ownerUserId: "demo-morgan", source: "legacy", flashEnabled: true, since: hoursAgo(now, 24 * 60) },
      { boardId: "board-emily-1", ownerUserId: "demo-emily", source: "legacy", flashEnabled: true, since: hoursAgo(now, 24 * 50) },
      { boardId: "board-jordan-1", ownerUserId: "demo-jordan", source: "legacy", flashEnabled: true, since: hoursAgo(now, 24 * 40) },
      // A community follow (a Simple board): flash off by default. Its card
      // comes from list_following_boards, polled, never live.
      { boardId: "board-sam-1", ownerUserId: "demo-sam", source: "community", flashEnabled: false, since: hoursAgo(now, 24 * 3) },
      { boardId: "board-sam-2", ownerUserId: "demo-sam", source: "community", flashEnabled: false, since: hoursAgo(now, 24 * 3) },
    ],
    followers: [
      { followerUserId: "demo-morgan", boardId: "studio-01", source: "legacy", since: hoursAgo(now, 24 * 60) },
      { followerUserId: "demo-theo", boardId: "studio-01", source: "community", since: hoursAgo(now, 24 * 2) },
      { followerUserId: "demo-riley", boardId: "studio-01", source: "community", since: hoursAgo(now, 24 * 4) },
    ],
    blocked: [{ userId: "demo-max", blockedAt: hoursAgo(now, 24 * 7) }],
    myBoardVisibility: joined ? { "studio-01": "public" } : {},
    myBoardFlash: {},
    reports: [],
    actionCount: 0,
  };
}
