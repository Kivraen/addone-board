// The color somebody's nudges and cheers have on their friends' boards. Pure: tested in tests/friend-color.test.mjs.

/** Ready-made ones. The first four are also what the server hands out by itself. */
export const FRIEND_COLORS = [
  { color: "#FF3296", name: "Pink" },
  { color: "#FF9632", name: "Orange" },
  { color: "#C8FF32", name: "Lime" },
  { color: "#32FFC8", name: "Mint" },
  { color: "#3296FF", name: "Blue" },
  { color: "#9632FF", name: "Violet" },
] as const;

/** Null: automatic. */
export const friendColorName = (color: string | null) => (color === null ? "Automatic" : (FRIEND_COLORS.find((ready) => ready.color === color)?.name ?? "Your own"));

/** As the server tells them: a number for the automatic color, 0 to 3, and "rrggbb" for one that was chosen. */
export function readFriendColor(color: unknown, tint: unknown): string {
  if (typeof tint === "string" && /^[0-9a-f]{6}$/i.test(tint)) return `#${tint.toUpperCase()}`;
  const at = typeof color === "number" && color >= 0 && color <= 3 ? Math.floor(color) : 0;
  return FRIEND_COLORS[at].color;
}

/** Nearer to white than this, it looks like a done day. */
const LEAST_SATURATION = 0.6;
/** Darker, the light is hardly seen. */
const LEAST_BRIGHTNESS = 0.9;
/** Hues that already say something on a board: a missed week, a reached goal. */
const TAKEN = [
  [-15, 25],
  [80, 145],
] as const;

function toHsv(hex: string) {
  const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  const most = Math.max(red, green, blue);
  const range = most - Math.min(red, green, blue);
  const turn = range === 0 ? 0 : most === red ? ((green - blue) / range) % 6 : most === green ? (blue - red) / range + 2 : (red - green) / range + 4;
  return { brightness: most, hue: (turn * 60 + 360) % 360, saturation: most === 0 ? 0 : range / most };
}

function toHex(hue: number, saturation: number, brightness: number) {
  const part = (at: number) => {
    const turn = (at + hue / 60) % 6;
    return Math.round(255 * brightness * (1 - saturation * Math.max(0, Math.min(turn, 4 - turn, 1))));
  };
  return `#${[5, 3, 1].map((at) => part(at).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

/** The nearest color that a friend can't mistake for a done day, a missed week or a reached goal. `hex`: #RRGGBB. `picked`: the hue chosen for it, which black, white and grey don't show themselves. */
export function friendColor(hex: string, picked?: number) {
  const { brightness, hue: own, saturation } = toHsv(hex);
  const hue = picked === undefined ? own : ((picked % 360) + 360) % 360;
  // From -180, so that red is in one piece.
  const signed = hue > 180 ? hue - 360 : hue;
  const taken = TAKEN.find(([from, to]) => signed > from && signed < to);
  const free = taken ? (signed - taken[0] < taken[1] - signed ? taken[0] : taken[1]) : signed;
  if (!taken && saturation >= LEAST_SATURATION && brightness >= LEAST_BRIGHTNESS) return hex.toUpperCase();
  return toHex((free + 360) % 360, Math.max(saturation, LEAST_SATURATION), Math.max(brightness, LEAST_BRIGHTNESS));
}
