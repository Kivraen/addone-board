// The five cheers of the Cheer button: a tap uses one, and one comes back every five minutes, for each friend's board apart.
// Quick taps go out together, and the board plays them as one show. Pure: tested in tests/cheer-volley.test.mjs.

import type { SentCheer } from "./cheers";

/** The five squares of the plus. The server counts the same (cheers_left). */
export const CHEERS = 5;
/** One comes back after this long: the server tells it with the cheers, and hears it with each one sent. */
let backAfter = 5 * 60_000;
export const backAfterMs = () => backAfter;
/** Quick taps go out this long after the last one, and at once when none is left. */
export const VOLLEY_REST_MS = 900;

type Target = Omit<SentCheer, "backIn" | "times">;
interface Volley {
  close: () => void;
  target: Target;
  timer?: ReturnType<typeof setTimeout>;
  times: number;
}

const open = new Map<string, Volley>();
/** When all five are back, for each board. Not there: they are. */
const fullAt = new Map<string, number>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const watching = new Set<() => void>();
const keyOf = ({ boardId, day, userId }: Target) => [userId, boardId, day].join();

function setFullAt(key: string, at: number) {
  clearTimeout(timers.get(key));
  const left = at - Date.now();
  if (left > 0) {
    fullAt.set(key, at);
    // Tells at each one that comes back.
    timers.set(key, setTimeout(() => setFullAt(key, at), left % backAfter || backAfter));
  } else {
    fullAt.delete(key);
    timers.delete(key);
  }
  watching.forEach((told) => told());
}

/** When all five are back. 0: they are. */
export function allBackAt(target: Target) {
  const at = fullAt.get(keyOf(target)) ?? 0;
  return at > Date.now() ? at : 0;
}

/** How many can be given now, 0 to 5. */
export const cheersLeft = (target: Target) => leftOf(allBackAt(target));
const leftOf = (at: number) => Math.max(0, Math.floor(CHEERS - Math.max(0, at - Date.now()) / backAfter));

/**
 * One tap more. The first of a volley gets the answer of `send`, which is told how many there were; null: it goes
 * along with the first. "empty": none is left, and it isn't counted.
 */
export function addTap(target: Target, send: (times: number) => Promise<number>): Promise<number> | "empty" | null {
  const key = keyOf(target);
  if (cheersLeft(target) < 1) return "empty";
  let volley = open.get(key);
  let answer: Promise<number> | null = null;
  if (!volley) {
    const first: Volley = { close: () => {}, target, times: 0 };
    answer = new Promise((resolve, reject) => {
      first.close = () => {
        clearTimeout(first.timer);
        open.delete(key);
        // They didn't go out: they are back at once.
        const back = () => setFullAt(key, allBackAt(target) - first.times * backAfter);
        send(first.times).then(
          (sent) => {
            if (sent === 0) back();
            resolve(sent);
          },
          (error) => (back(), reject(error)),
        );
      };
    });
    open.set(key, first);
    volley = first;
  }
  volley.times += 1;
  setFullAt(key, Math.max(allBackAt(target), Date.now()) + backAfter);
  clearTimeout(volley.timer);
  if (cheersLeft(target) < 1) volley.close();
  else volley.timer = setTimeout(volley.close, VOLLEY_REST_MS);
  return answer;
}

/** What the server tells: how fast they come back, and of a board that this phone doesn't know of, as after a start of the app. */
export function learnCheers(sent: SentCheer[], backEvery = backAfter) {
  if (backEvery !== backAfter) {
    // As many are missing as before.
    const missing = [...fullAt].map(([key, at]) => [key, (at - Date.now()) / backAfter] as const);
    backAfter = backEvery;
    missing.forEach(([key, count]) => setFullAt(key, Date.now() + count * backAfter));
  }
  sent.forEach(({ backIn = 0, ...target }) => {
    if (backIn > 0 && !fullAt.has(keyOf(target))) setFullAt(keyOf(target), Date.now() + backIn);
  });
}

/** Another person uses the app now: their five are their own, and nothing of the last one goes out in their name. */
export function forgetCheers() {
  open.forEach((volley) => clearTimeout(volley.timer));
  open.clear();
  timers.forEach((timer) => clearTimeout(timer));
  timers.clear();
  fullAt.clear();
  watching.forEach((told) => told());
}

/** Told when one is used or comes back. */
export function watchCheers(told: () => void) {
  watching.add(told);
  return () => void watching.delete(told);
}

/** Tapped, and not sent yet. */
export const waitingTaps = (): SentCheer[] => [...open.values()].map(({ target, times }) => ({ ...target, times }));

/** The app leaves the screen: a timer might not run there. */
export const sendTapsNow = () => [...open.values()].forEach((volley) => volley.close());
