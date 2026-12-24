// The boards as the server last sent them, kept on this device so that the app opens with them
// while it asks again. The rows are kept, not the finished boards: which day is today is worked
// out again when they are read. Pure: tested in tests/kept-boards.test.mjs.

import type { OwnedBoardRows } from "@/lib/supabase/addone-repository";

const KEY = "addone-kept-boards";
/** Raise it when the rows change shape: older ones are then ignored. */
const VERSION = 1;

interface Storage {
  getItem: (key: string) => Promise<string | null>;
  removeItem: (key: string) => Promise<void>;
  setItem: (key: string, value: string) => Promise<void>;
}

/** Only boards in everyday use. One in setup, recovery or removal is shown from a fresh answer alone. */
export function areKeepable(rows: OwnedBoardRows) {
  return (
    rows.memberships.length > 0 &&
    rows.memberships.every(({ device }) => {
      if (!device || (device.recovery_state ?? "ready") !== "ready" || (device.account_removal_state ?? "active") !== "active") return false;
      // Newest first: only the last setup of a board says whether it is finished.
      const setup = rows.claimedSessions.find((session) => session.device_id === device.id);
      return !setup || Boolean(setup.finalized_at);
    })
  );
}

/** What a heartbeat changes. A board that only said "still here" isn't written again. */
const HEARTBEAT = new Set(["last_seen_at", "last_sync_at", "updated_at"]);

export function createKeptBoards(storage: Storage) {
  let lastWritten = "";
  // One after another, so that a write never lands behind the removal at sign-out.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(step: () => Promise<T>) => {
    const next = queue.then(step);
    queue = next.catch(() => undefined);
    return next;
  };

  const forget = () => {
    lastWritten = "";
    return inTurn(() => storage.removeItem(KEY));
  };

  return {
    forget,
    keep: (userId: string, rows: OwnedBoardRows) => {
      if (!areKeepable(rows)) return forget();
      const written = JSON.stringify([userId, rows], (key, value) => (HEARTBEAT.has(key) ? undefined : value));
      if (written === lastWritten) return Promise.resolve();
      lastWritten = written;
      const text = JSON.stringify({ rows, userId, version: VERSION }, (key, value) => (key === "device_auth_token_hash" ? undefined : value));
      return inTurn(() => storage.setItem(KEY, text));
    },
    read: async (userId: string): Promise<OwnedBoardRows | null> => {
      const text = await inTurn(() => storage.getItem(KEY));
      if (!text) return null;
      try {
        const kept = JSON.parse(text) as { rows: OwnedBoardRows; userId: string; version: number };
        return kept.version === VERSION && kept.userId === userId && areKeepable(kept.rows) ? kept.rows : null;
      } catch {
        return null;
      }
    },
  };
}
