import type { AddOneDevice } from "@/types/addone";

/** "52 days done since September": all habits of mine together. Null before the first day. */
export function daysDoneLine(boards: readonly Pick<AddOneDevice, "habitStartedOnLocal" | "recordedDaysTotal">[], now = new Date()): string | null {
  const counted = boards.filter((board) => board.recordedDaysTotal > 0);
  const days = counted.reduce((sum, board) => sum + board.recordedDaysTotal, 0);
  if (days === 0) return null;
  const done = `${days.toLocaleString("en-US")} ${days === 1 ? "day" : "days"} done`;
  // One start that isn't known could be the earliest.
  if (counted.some((board) => !board.habitStartedOnLocal)) return done;
  const first = counted.map((board) => board.habitStartedOnLocal!.slice(0, 10)).sort()[0];
  const isThisYear = first.slice(0, 4) === String(now.getFullYear());
  const since = new Date(`${first}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC", year: isThisYear ? undefined : "numeric" });
  return `${done} since ${since}`;
}
