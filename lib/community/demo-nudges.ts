// Nudges in the sample: two received while today is open, one with a rude word, and whoever hasn't done today can be nudged.

import type { Nudges, PastNudge, ReceivedNudge } from "@/lib/nudges";
import { NUDGE_COLOR } from "@/lib/nudges";

import { demoAvatarUrl } from "./demo-avatars";
import { createDemoCommunity } from "./demo-community";
import { demoDay } from "./demo-day";
import { demoSharedBoards } from "./demo-friends";
import { checkedInToday, completedWeek } from "./today";

/** `openToday`: a board of mine without a check-in today. */
export function demoNudges(openToday: string | null, now = Date.now()): Nudges {
  const { follows, people } = createDemoCommunity({ joined: true, now });
  const day = demoDay(now);
  const boards = people.flatMap((person) => person.boards.map((board) => ({ board, person })));
  const shared = demoSharedBoards();
  return {
    allowed: true,
    available: true,
    hidesWords: true,
    // The boards under Following first: a page of a person can show others.
    open: [...shared.flatMap((board) => (board.boardId && board.ownerUserId && !checkedInToday(board, new Date(now)) && completedWeek(board, new Date(now)) === null ? [{ boardId: board.boardId, day, name: board.ownerName, userId: board.ownerUserId }] : [])), ...boards.flatMap(({ board, person }) =>
      !shared.some(({ boardId }) => boardId === board.boardId) &&
      board.mode === "goal" &&
      follows.some((follow) => follow.boardId === board.boardId) &&
      !board.days[0][board.todayRow] && board.days[0].filter(Boolean).length < board.weeklyTarget
        ? [{ boardId: board.boardId, day, name: person.displayName, userId: person.userId }]
        : [],
    )],
    received:
      openToday
        ? [
            { avatarUrl: demoAvatarUrl("demo-jordan"), boardId: openToday, color: NUDGE_COLOR, dark: false, day, handle: "jordanpark", id: "demo-nudge-1", message: "Shoes on. I’m doing mine right now!", name: "Jordan Park", userId: "demo-jordan" },
            // Waits behind "Show", so that the switch can be tried.
            { avatarUrl: demoAvatarUrl("demo-sam"), boardId: openToday, color: NUDGE_COLOR, dark: false, day, handle: "samrivera", id: "demo-nudge-2", message: "No bullshit today. Lace up!", name: "Sam Rivera", rude: true, userId: "demo-sam" },
          ]
        : [],
    sent: [],
  };
}

/** Those that wait, and two of days before. */
export function demoNudgeHistory(waiting: ReceivedNudge[], now = Date.now()): PastNudge[] {
  const HOUR = 3_600_000;
  const at = (hours: number) => new Date(now - hours * HOUR).toISOString();
  const before = (id: number, person: string, name: string, message: string, hours: number): PastNudge => ({ at: at(hours), avatarUrl: demoAvatarUrl(`demo-${person}`), boardId: "", color: NUDGE_COLOR, dark: false, day: at(hours).slice(0, 10), handle: name.toLowerCase().replace(" ", ""), id: `demo-nudge-${id}`, message, name, userId: `demo-${person}` });
  return [
    ...waiting.map((nudge, index) => ({ ...nudge, at: at(0.1 + index * 0.5) })),
    before(3, "emily", "Emily Chen", "Two more to go this week!", 27),
    before(4, "morgan", "Morgan Lee", "Five minutes still count.", 74),
  ];
}
