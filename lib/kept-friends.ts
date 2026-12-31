// The boards of the people I follow as the server last sent them, kept on this device so that they stand on Home at
// once while the app asks again. Pure: tested in tests/kept-friends.test.mjs.

import type { BoardChoice, CommunityMe, FollowingBoard } from "@/lib/community/types";

const KEY = "addone-kept-friends";
/** Raise it when one of these changes shape: older ones are then ignored. */
const VERSION = 1;
/** Older ones say nothing about this week, and someone may have stopped sharing since. */
export const KEPT_FRIENDS_MS = 3 * 86_400_000;

interface Storage {
  getItem: (key: string) => Promise<string | null>;
  removeItem: (key: string) => Promise<void>;
  setItem: (key: string, value: string) => Promise<void>;
}

/** With the two answers that open the boards of others: whether there is a community, and that I said who sees mine. */
export interface KeptFriends {
  boards: FollowingBoard[];
  choice: BoardChoice;
  me: CommunityMe;
}

export function createKeptFriends(storage: Storage) {
  let last: { text: string; userId: string } | null = null;
  // One after another, so that a write never lands behind the removal at sign-out.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(step: () => Promise<T>) => {
    const next = queue.then(step);
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    forget: () => {
      last = null;
      return inTurn(() => storage.removeItem(KEY));
    },
    /** `at`: when the server sent the boards. */
    keep: (userId: string, friends: KeptFriends, at: number) => {
      const text = JSON.stringify(friends);
      // Unchanged, only its age is new, and that is written once an hour.
      const hour = Math.floor(at / 3_600_000);
      const same = `${hour} ${text}`;
      if (last?.userId === userId && last.text === same) return Promise.resolve();
      last = { text: same, userId };
      return inTurn(() => storage.setItem(KEY, JSON.stringify({ at, friends, userId, version: VERSION })));
    },
    read: async (userId: string, now = Date.now()): Promise<KeptFriends | null> => {
      const text = await inTurn(() => storage.getItem(KEY));
      if (!text) return null;
      try {
        const kept = JSON.parse(text) as { at: number; friends: KeptFriends; userId: string; version: number };
        const age = now - kept.at;
        return kept.version === VERSION && kept.userId === userId && age < KEPT_FRIENDS_MS && Array.isArray(kept.friends.boards) ? kept.friends : null;
      } catch {
        return null;
      }
    },
  };
}
