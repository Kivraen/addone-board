// What stands under the habit's name on Home. Pure, so the tests can load it on its own.

const CHECKED_IN = "Checked in today";
const GOAL_REACHED = "Checked in · Weekly goal reached";

interface Today {
  /** This week's days, with today as `isDone` says it. */
  count: number;
  /** Today as it shows, also while it is being saved. */
  isDone: boolean;
  simple?: unknown;
  /** "done" once it is saved. */
  state: string;
  subtitle: string;
  target: number;
}

export function detailOf({ count, simple, state, subtitle, target }: Today) {
  if (state !== "done") return subtitle;
  return !simple && count >= target ? GOAL_REACHED : CHECKED_IN;
}

/** All that can stand there today, before and after a check-in: the page keeps room for it. */
export function detailsOf({ count, isDone, simple, subtitle, target }: Today) {
  const reaches = !simple && count + (isDone ? 0 : 1) >= target;
  return [subtitle, CHECKED_IN, ...(reaches ? [GOAL_REACHED] : [])].filter(Boolean);
}
