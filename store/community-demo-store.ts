import { create } from "zustand";

import { addLocalDays } from "@/lib/board-layout";
import { demoAvatarUrl } from "@/lib/community/demo-avatars";
import { createDemoCommunity, DemoCommunityState } from "@/lib/community/demo-community";
import { demoSharedBoards } from "@/lib/community/demo-friends";

/**
 * Demo-only switch for seeing every community state without a backend. On web
 * it comes from `?communityState=` (joined, offline, rate_limited, suspended,
 * hidden, error, loading, empty, cap); otherwise it is "none".
 */
export type CommunityDemoSimulation =
  | "none"
  | "joined"
  | "offline"
  | "rate_limited"
  | "suspended"
  | "hidden"
  | "error"
  | "loading"
  | "empty"
  | "cap";

const SIMULATIONS: CommunityDemoSimulation[] = [
  "joined",
  "offline",
  "rate_limited",
  "suspended",
  "hidden",
  "error",
  "loading",
  "empty",
  "cap",
];

function readSimulation(): CommunityDemoSimulation {
  if (process.env.EXPO_OS !== "web") return "none";
  const search = globalThis.location?.search ?? "";
  const match = search.match(/[?&]communityState=([a-z_]+)/);
  const value = match?.[1] as CommunityDemoSimulation | undefined;
  return value && SIMULATIONS.includes(value) ? value : "none";
}

function initialState(simulation: CommunityDemoSimulation): DemoCommunityState {
  const joined = simulation !== "none";
  const state = createDemoCommunity({
    joined,
    status: simulation === "suspended" ? "suspended" : simulation === "hidden" ? "hidden" : "active",
  });
  if (simulation === "empty") {
    return {
      ...state,
      people: [],
      follows: [],
      followers: [],
      blocked: [],
    };
  }
  const friends = demoSharedBoards();
  return {
    ...state,
    people: state.people.map((person) => ({
      ...person,
      avatarUrl: demoAvatarUrl(person.userId),
      // A friend's page shows the board that stands under Following.
      boards: person.boards.map((board) => {
        const friend = friends.find((other) => other.boardId === board.boardId);
        if (!friend) return board;
        const { dayIndex, weekIndex } = friend.today;
        return {
          ...board,
          days: friend.days,
          todayRow: dayIndex,
          currentWeekStart: addLocalDays(friend.logicalToday, -dayIndex),
          lastActivityAt: friend.days[weekIndex][dayIndex] ? new Date().toISOString() : board.lastActivityAt,
        };
      }),
    })),
  };
}

interface CommunityDemoStore {
  simulation: CommunityDemoSimulation;
  state: DemoCommunityState;
  update: (updater: (state: DemoCommunityState) => DemoCommunityState) => void;
}

const simulation = readSimulation();

export const useCommunityDemoStore = create<CommunityDemoStore>((set) => ({
  simulation,
  state: initialState(simulation),
  update: (updater) => set((current) => ({ state: updater(current.state) })),
}));
