// The way of a cheer in the app, from its button to today's light. The board draws its own: lib/cheer-picture.ts. Pure.

export interface Point {
  x: number;
  y: number;
}
/** The two points that bend the way. */
export type Bends = [Point, Point];

const STEPS = 24;

/** How far a way gets from the straight line, below zero on its other side, and its sharpest turn from one step to the next, in radians. */
export function shapeOf(from: Point, [one, two]: Bends, to: Point) {
  const at = Array.from({ length: STEPS + 1 }, (_, step) => {
    const [way, back] = [step / STEPS, 1 - step / STEPS];
    const [a, b, c, d] = [back ** 3, 3 * back ** 2 * way, 3 * back * way ** 2, way ** 3];
    return { x: a * from.x + b * one.x + c * two.x + d * to.x, y: a * from.y + b * one.y + c * two.y + d * to.y };
  });
  const [across, down] = [to.x - from.x, to.y - from.y];
  const off = at.map(({ x, y }) => (across * (y - from.y) - (x - from.x) * down) / Math.max(1, Math.hypot(across, down))).reduce((most, each) => (Math.abs(each) > Math.abs(most) ? each : most));
  const angles = at.slice(1).map(({ x, y }, index) => Math.atan2(y - at[index].y, x - at[index].x));
  const turn = Math.max(...angles.slice(1).map((angle, index) => Math.abs(Math.atan2(Math.sin(angle - angles[index]), Math.cos(angle - angles[index])))));
  return { off, turn };
}

/**
 * Another way each time, in one sweep: it leaves the button somewhere between straight up or down and straight across,
 * always towards the light, and comes into it from the button's side, from above or below. Which side of the straight
 * line it swings to, and how far, is drawn first; the way that fits best is taken. `light`: the distance
 * from one light to the next.
 */
export function cheerBends(from: Point, to: Point, light: number, random = Math.random): Bends {
  const [across, down] = [to.x - from.x, to.y - from.y];
  const far = Math.hypot(across, down);
  // Right above or below the light there is no side: then either one.
  const side = Math.abs(across) > light ? Math.sign(across) : random() < 0.5 ? -1 : 1;
  // Where it goes mostly up or down, it swings out to the side a little.
  const wide = Math.max(Math.abs(across), far * 0.8);
  const swing = (random() < 0.5 ? -1 : 1) * (2 + random() * 4);
  let best: Bends | null = null;
  let least = Infinity;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const angle = ((2 + random() * 86) * Math.PI) / 180;
    const pull = far * (0.25 + random() * 0.45);
    const bends: Bends = [
      { x: from.x + side * Math.min(Math.sin(angle) * pull, wide / 2), y: from.y + Math.sign(down || 1) * Math.cos(angle) * pull },
      { x: to.x - side * wide * (0.15 + random() * 0.3), y: to.y + (random() * 16 - 8) * light },
    ];
    const { off, turn } = shapeOf(from, bends, to);
    const amiss = Math.abs(off / light - swing) + Math.max(0, turn - 0.2) * 40 + (Math.abs(off) < light * 1.5 ? 10 : 0);
    if (amiss < least) [best, least] = [bends, amiss];
  }
  return best!;
}
