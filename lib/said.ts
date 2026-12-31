import { create } from "zustand";

import { announce } from "@/lib/announce";
// What a tap did, or why it did nothing, said where it was tapped. Nothing is ever laid over the page for it
// (the app has no messages at the top). `say` is called with the name of a place, and `Said` or `useSaid` there shows it.

export interface SaidNews {
  at: number;
  isError: boolean;
  place: string;
  text: string;
}

export const useSaidStore = create<{ news: SaidNews | null }>(() => ({ news: null }));

/** Older than this it is no news any more, also when nobody has seen it. */
const OLD_MS = 90_000;
const SHORT_MS = 3_800;
const PER_LETTER_MS = 65;

/** How long it stands there. What went wrong stays longer. */
export const staysFor = ({ isError, text }: Pick<SaidNews, "isError" | "text">) => Math.max(isError ? SHORT_MS + 1_200 : SHORT_MS, 1_200 + text.length * PER_LETTER_MS);

/** Whether this is for one of these places, and still news. */
export const isFor = (news: SaidNews | null, places: readonly string[], now: number): news is SaidNews => news !== null && places.includes(news.place) && now - news.at < OLD_MS;

/** `place`: what it belongs to. It waits there until its page is seen. */
export function say(place: string, text: string, { isError = false }: { isError?: boolean } = {}) {
  announce(text);
  useSaidStore.setState({ news: { at: Date.now(), isError, place, text } });
}

export const sayProblem = (place: string, text: string) => say(place, text, { isError: true });

export const NOT_SAVED = "Not saved. Check your connection.";

/** Another try: what the last one said is over. */
export function hush(place: string) {
  if (useSaidStore.getState().news?.place === place) clearSaid();
}

export function clearSaid(news = useSaidStore.getState().news) {
  useSaidStore.setState((state) => (state.news === news ? { news: null } : state));
}
