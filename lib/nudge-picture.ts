// How a nudge blinks: today's light, over the board as it is. The board does the same by itself (apply_board_art with
// "nudge", Docs/AddOne_Device_Cloud_Contract.md), and the database sends it the same pace (play_nudges). Pure.

/** From one pulse to the next for one, two, three and more friends. Always far below three flashes a second, which can hurt people sensitive to them. */
const BEATS_MS = [2800, 1500, 900, 600];
/** This part of a pulse the light comes up, the rest it goes out again. */
export const NUDGE_RISE = 0.4;
/** This many take turns; more only make it faster. */
const AT_MOST = 4;

export const nudgeBeatMs = (friends: number) => BEATS_MS[Math.min(Math.max(friends, 1), BEATS_MS.length) - 1];

/** How bright it is, 0 to 1, at that part of a pulse. */
export function nudgePulse(at: number) {
  "worklet";
  return (1 - Math.cos(Math.PI * (at < NUDGE_RISE ? at / NUDGE_RISE : (1 - at) / (1 - NUDGE_RISE)))) / 2;
}

/** Today's light after that time: each pulse is another friend's. `friends`: their colors, "#RRGGBB", at least one. */
export function nudgeLight(elapsedMs: number, friends: string[]): [number, number, number] {
  const beat = nudgeBeatMs(friends.length);
  const shown = friends.slice(0, AT_MOST);
  const color = shown[Math.floor(elapsedMs / beat) % shown.length];
  const share = nudgePulse((elapsedMs % beat) / beat);
  return [1, 3, 5].map((from) => Math.round(Number.parseInt(color.slice(from, from + 2), 16) * share)) as [number, number, number];
}

/** Today's light once a press stopped it, and the button beside it, in the app: that friend's color, very dim. The board itself is dark there. */
export const stoppedLight = (color: string) => [1, 3, 5].map((from) => Math.round(Number.parseInt(color.slice(from, from + 2), 16) * 0.3 + 26)) as [number, number, number];
export const stoppedColor = (color: string) => `rgb(${stoppedLight(color).join()})`;

/** Whether a board says in its snapshot that it blinks. */
export function readNudgeBlinks(value: unknown, now: number) {
  const until = (value as { until?: unknown } | null | undefined)?.until;
  return typeof until === "string" && Date.parse(until) > now;
}
