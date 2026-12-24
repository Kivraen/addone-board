// The app has no colour of its own: what stands out takes the main colour of the board it is about,
// the colour of its days. Without a board, or with a white one, that is white.

import type { BoardPalette } from "../types/addone";

type Rgb = [number, number, number];

/** Where no board is meant: signing in, setup, the account. */
export const NEUTRAL_ACCENT = "#F9F9F9";
/** The lightest grey the accent stands on, a card. */
const GROUND: Rgb = [0x1c, 0x1d, 0x20];
const DARK_TEXT = "#0A0B0D";
/** What small text needs to be readable (WCAG AA). */
const READABLE = 4.5;

function parse(hex: string): Rgb | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

const format = (rgb: Rgb) => `#${rgb.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
const mix = (from: Rgb, to: Rgb, share: number) => from.map((part, index) => part + (to[index] - part) * share) as Rgb;

function luminance(rgb: Rgb) {
  const [r, g, b] = rgb.map((part) => {
    const value = part / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const [light, dark] = [luminance(parse(a) ?? GROUND), luminance(parse(b) ?? GROUND)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The board's day colour, made lighter only as far as it must be to be read on the app's dark ground. */
export function accentOf(palette: Pick<BoardPalette, "dayOn"> | null | undefined): string {
  const own = palette ? parse(palette.dayOn) : null;
  // White is the app's own white; a colour with almost no light in it has none to show.
  if (!own || Math.min(...own) > 249 || Math.max(...own) < 24) return NEUTRAL_ACCENT;
  for (let share = 0; share < 1; share += 0.05) {
    const color = format(mix(own, [255, 255, 255], share));
    if (contrast(color, format(GROUND)) >= READABLE) return color;
  }
  return NEUTRAL_ACCENT;
}

/** Text and marks on a surface filled with the accent. */
export function onAccent(accent: string): string {
  return contrast(accent, DARK_TEXT) >= contrast(accent, "#FFFFFF") ? DARK_TEXT : "#FFFFFF";
}

/** A dark surface with a breath of the accent: `share` 0 is the ground itself. */
export function accentTint(accent: string, share: number, ground = "#17181B"): string {
  return format(mix(parse(ground) ?? GROUND, parse(accent) ?? GROUND, share));
}
