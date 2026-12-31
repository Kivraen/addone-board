import { createContext, use, useRef } from "react";

import { buildBoardCells, isDayDoneOn, isSimpleBoard } from "@/lib/board";
import { boardCountWithUnfinished } from "@/lib/owned-boards";
import type { AddOneDevice } from "@/types/addone";

/** What a friend's card has to know of my own boards. */
export interface MyBoards {
  /** Also those whose setup isn't finished. */
  all: { id: string; inApp: boolean }[];
  count: number;
  /** With the one whose setup isn't finished. */
  countWithUnfinished: number;
  /** The day on this phone. What a card says of today ends with it, also for a friend whose board tells nothing new. */
  day: string;
  /** One of them is done today, or its week is complete: only then I can nudge. */
  didOne: boolean;
  hasLoaded: boolean;
  /** One that hangs somewhere, not only in the app. */
  hasReal: boolean;
  /** The first one that isn't done. */
  openBoardId: string | null;
}

/** Only who did theirs can nudge: one of my boards is done today, or its week is complete. */
function didMine(device: AddOneDevice) {
  // By its date: a board without a weekly goal has its days in other places.
  if (isDayDoneOn(device, device.logicalToday)) return true;
  if (isSimpleBoard(device) || device.weeklyTarget <= 0) return false;
  return buildBoardCells(device).slice(0, 7).filter((row) => row[device.today.weekIndex] === "done").length >= device.weeklyTarget;
}

export const MyBoardsContext = createContext<MyBoards>({ all: [], count: 0, countWithUnfinished: 0, day: "", didOne: false, hasLoaded: false, hasReal: false, openBoardId: null });

/**
 * Worked out once for the whole app, and the same object until one of these changes. My boards themselves are new with
 * every read: a hundred friends' cards that each listened to them were all drawn again twice a minute.
 */
export function useMyBoardsValue({ allDevices, devices, hasLoaded, unfinishedSetup }: { allDevices: AddOneDevice[]; devices: AddOneDevice[]; hasLoaded: boolean; unfinishedSetup: Parameters<typeof boardCountWithUnfinished>[1] }): MyBoards {
  const open = devices.filter((device) => !didMine(device));
  const now: MyBoards = {
    all: allDevices.map(({ id, inApp }) => ({ id, inApp: Boolean(inApp) })),
    count: devices.length,
    countWithUnfinished: boardCountWithUnfinished(devices, unfinishedSetup),
    day: new Date().toDateString(),
    didOne: open.length < devices.length,
    hasLoaded,
    hasReal: devices.some(({ inApp }) => !inApp),
    openBoardId: open[0]?.boardId ?? null,
  };
  const key = JSON.stringify(now);
  const kept = useRef({ key, now });
  if (kept.current.key !== key) kept.current = { key, now };
  return kept.current.now;
}

export const useMyBoards = () => use(MyBoardsContext);
