// What the server tells an open app: a followed board changed, or somebody cheered or nudged me
// (supabase/migrations/20270111100000_tell_open_apps.sql). The app then reads it as always.
// Pure: tested in tests/people-live.test.mjs.

const SPAN_MS = 60 * 60_000;
const QUICK_READS = 60;
const QUICK_GAP_MS = 1_000;
const SLOW_GAP_MS = 20_000;

/**
 * How long the next read waits. The first is at once, then one a second. After 60 in an hour one every
 * 20 seconds, as often as People reads anyway: the server allows 360 an hour, for
 * all devices of a person together. `reads`: when the last ones were.
 */
export function waitForRead(reads: number[], now: number): number {
  const recent = reads.filter((at) => at <= now && now - at < SPAN_MS);
  if (recent.length === 0) return 0;
  return Math.max(0, Math.max(...recent) + (recent.length < QUICK_READS ? QUICK_GAP_MS : SLOW_GAP_MS) - now);
}

/** Runs `read` for everything told since the last time, no more often than `waitForRead` allows. */
export function spacedReads(read: (boards: Set<string>) => void) {
  let reads: number[] = [];
  let told = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    const boards = told;
    timer = null;
    told = new Set();
    reads = [...reads.slice(1 - QUICK_READS), Date.now()];
    read(boards);
  };
  return {
    stop: () => {
      if (timer) clearTimeout(timer);
      timer = null;
    },
    tell: (board: string) => {
      told.add(board);
      timer ??= setTimeout(run, waitForRead(reads, Date.now()));
    },
  };
}

/** The board a message is about. Null: it isn't one of ours. */
export function boardOf(message: unknown): string | null {
  const board = (message as { payload?: { board?: unknown } } | null)?.payload?.board;
  return typeof board === "string" && board ? board : null;
}
