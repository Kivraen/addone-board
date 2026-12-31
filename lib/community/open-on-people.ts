// A tap on a friend's habit on Home opens People at that board. Home asks here, and People goes there once it is on screen.

export interface AskedBoard {
  /** Tells one tap from the next, also on the same board. */
  at: number;
  /** The SharedBoard's `id`. */
  id: string;
}

let asked: AskedBoard | null = null;
let count = 0;
const listeners = new Set<() => void>();

const set = (next: AskedBoard | null) => {
  if (asked === next) return;
  asked = next;
  for (const listener of listeners) listener();
};

export const askForBoard = (id: string) => set({ at: ++count, id });
/** People was left: the next visit starts as usual. */
export const forgetAskedBoard = () => set(null);
export const askedBoard = () => asked;
export function onAskedBoard(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The person asked for is always a card: who would only be a line further down comes first. Everybody else stays in
 * order. `cardCount`: so many of them are cards.
 */
export function withAskedPerson<Person extends { boards: { id: string }[] }>(people: Person[], cardCount: number, id: string | null): { cardCount: number; people: Person[] } {
  const index = id === null ? -1 : people.findIndex(({ boards }) => boards.some((board) => board.id === id));
  if (index < cardCount) return { cardCount, people };
  return { cardCount: cardCount + 1, people: [people[index], ...people.filter((_, other) => other !== index)] };
}
