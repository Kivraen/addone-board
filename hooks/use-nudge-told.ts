import { useSyncExternalStore } from "react";

/** How long the line about a friend's board says more, after a tap on its Cheer or Nudge button. */
const TELLS_MS = 3_800;
/** What went wrong stays longer, as everywhere (lib/said.ts). */
const TELLS_ERROR_MS = 5_000;

/** What a tap on Cheer has to say. "sent": how often I cheered, counting on. Before " · " is what fits in a row on Home. */
export type CheerTold = "sent" | { isError: boolean; text: string };

/** The same where there is room for a few words only. `id`: counting on, only the number changes. */
export function shortTold(cheerSays: CheerTold | null | undefined, times: number, says?: string | null) {
  if (cheerSays === "sent") return { id: "cheered", isError: false, text: times > 1 ? `You cheered ×${times}` : "You cheered" };
  const text = (cheerSays?.text ?? says)?.split(" · ")[0];
  return text ? { id: text, isError: cheerSays?.isError ?? false, text } : null;
}

interface Told {
  cheer: CheerTold | null;
  /** The board, or the person where a cheer is for nobody's board in particular. */
  of: string;
}

let told: Told | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
function set(next: Told | null) {
  told = next;
  listeners.forEach((listener) => listener());
}
function tell(next: Told) {
  clearTimeout(timer);
  timer = setTimeout(() => set(null), typeof next.cheer === "object" && next.cheer?.isError ? TELLS_ERROR_MS : TELLS_MS);
  set(next);
}

/** The button has no room for words: they stand for a moment where the board says "Not yet today". */
export const tellOfNudge = (boardId: string) => tell({ cheer: null, of: boardId });

/** The same for a cheer, in place of a message over the page. */
export const tellOfCheer = (of: string, cheer: CheerTold) => tell({ cheer, of });

/** The board whose line says more just now. */
export const useTold = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => told,
    () => null,
  );
