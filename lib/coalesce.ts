// One board change arrives as several live messages at once, and a page that opens joins several
// channels at once. Each asks for the same read. This makes one read of them. Pure: tested in
// tests/coalesce.test.mjs.

/** Runs `task` once, `waitMs` after the first of several calls. `isStrong` is true when any of them was. */
export function coalesce(task: (isStrong: boolean) => void, waitMs: number) {
  let isPlanned = false;
  let isStrong = false;
  return (strong = false) => {
    isStrong ||= strong;
    if (isPlanned) return;
    isPlanned = true;
    setTimeout(() => {
      const wasStrong = isStrong;
      isPlanned = false;
      isStrong = false;
      task(wasStrong);
    }, waitMs);
  };
}
