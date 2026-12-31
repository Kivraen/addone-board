/** In "Friends this week" (components/cheers/week-list.tsx): the heading, a person's first habit, and each further one. */
const HEADING = 44;
const PERSON = 68;
const FURTHER = 56;
/** Below the last thing on the page, above the tabs. */
const END = 24;
/** Beyond this much the groups would no longer belong together. */
const MOST = 280;
/** A few points more or less are not worth a movement. */
const WORTH = 24;

/** About how high "Friends this week" is, with so many habits of each person. Known before it is drawn, so that Home opens in its place. */
export function friendsHeight(habits: readonly number[]) {
  return habits.length === 0 ? 0 : HEADING + habits.reduce((sum, count) => sum + PERSON + Math.max(0, count - 1) * FURTHER, 0);
}

/**
 * What Home's gaps share when the page is shorter than the screen: without friends, or with one or two on a tall phone.
 * `page` is what my own page takes with its usual gaps, `below` what comes after it.
 */
export function homeRest({ below, page, room }: { below: number; page: number; room: number }) {
  const free = room - page - below - (below > 0 ? END : 0);
  return free < WORTH ? 0 : Math.round(Math.min(MOST, free));
}
