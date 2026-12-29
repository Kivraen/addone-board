// The page "From friends", without a screen: cheers and nudges I got, in one list. Pure: tested in tests/from-friends.test.mjs.

import { type CheersOfPerson, cheersByTime, timeTitle, TIME_TITLES, type ReceivedCheer } from "@/lib/cheers";
import type { PastNudge } from "@/lib/nudges";

/** One line: all cheers of a person under that title, or one nudge, because each has its own words. */
export type FromFriend = { at: string; /** Which of my habits it was for, when I have several. */ habit?: string; key: string } & ({ cheer: CheersOfPerson } | { nudge: PastNudge });

/** The habit on each of my boards, by the board's id. */
export type Habits = Record<string, string>;

/** Newest first, under Today, Yesterday, Last 7 days and Earlier. */
export function fromFriends(received: ReceivedCheer[], nudges: PastNudge[], now = Date.now(), habits: Habits = {}) {
  const isMany = Object.keys(habits).length > 1;
  const cheered = new Map(cheersByTime(received, now, isMany).map(({ people, title }) => [title, people]));
  return TIME_TITLES.map((title) => ({
    entries: [
      ...(cheered.get(title) ?? []).map((cheer): FromFriend => ({ at: cheer.at, cheer, habit: isMany ? habits[cheer.boardId ?? ""] : undefined, key: `cheer ${cheer.userId} ${cheer.boardId ?? ""}` })),
      ...nudges.filter((nudge) => timeTitle(nudge.at, now) === title).map((nudge): FromFriend => ({ at: nudge.at, habit: isMany ? habits[nudge.boardId] : undefined, key: nudge.id, nudge })),
    ].sort((a, b) => (Date.parse(b.at) || now) - (Date.parse(a.at) || now)),
    title,
  })).filter(({ entries }) => entries.length > 0);
}
