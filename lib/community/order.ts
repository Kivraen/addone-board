// The order somebody gave the people they follow. Pure, so the tests can load it on its own.

export interface PlaceOrder {
  ids: string[];
  /** False: sorted automatically. The order stays for when it is wanted again. */
  isOn: boolean;
}

/** From when Home and People had one order: each goes on with a copy of it. */
export function withHomeApart<Order extends PlaceOrder>({ of }: { of: Record<string, Order> }): { of: Record<string, Order & { home: PlaceOrder }> } {
  return { of: Object.fromEntries(Object.entries(of ?? {}).map(([scope, order]) => [scope, { ...order, home: { ids: order.ids, isOn: order.isOn } }])) };
}

/** By `ids`; whoever isn't in it yet comes last, in the order they came in. */
export function inMyOrder<Item>(items: Item[], keyOf: (item: Item) => string, ids: string[]): Item[] {
  const place = new Map(ids.map((id, index) => [id, index]));
  return [...items].sort((a, b) => (place.get(keyOf(a)) ?? ids.length) - (place.get(keyOf(b)) ?? ids.length));
}

/** Who isn't on Home, after somebody was put there or taken off. */
export function withoutHome(notHome: string[], id: string, isHome: boolean): string[] {
  const others = notHome.filter((other) => other !== id);
  return isHome ? others : [...others, id];
}

const PULL_ROOM = 72;
const PULL_SPEED = 520;

export function moved<Item>(list: Item[], from: number, to: number): Item[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** The new order of those on screen. Who isn't there right now, as before their boards are read, keeps a place behind the same person. */
export function withAbsent(order: string[], before: string[]): string[] {
  const next = [...order];
  before.forEach((id, index) => {
    if (next.includes(id)) return;
    const above = index > 0 ? next.indexOf(before[index - 1]) : -1;
    next.splice(above + 1, 0, id);
  });
  return next;
}

/**
 * Where a row belongs that is held with its upper edge at `edge`, among the others in their present order: below those
 * it has passed by half. By its middle, a tall row would change places by being held.
 */
export function placeAt(edge: number, others: number[]): number {
  "worklet";
  let top = 0;
  let place = 0;
  for (const height of others) {
    if (top + height / 2 < edge) place += 1;
    top += height;
  }
  return place;
}

/**
 * How fast a page scrolls, in points a second, while a held row is this close to the edge of what can be seen: slow
 * at first, faster towards the edge. Never on past the end of the list.
 */
export function pullAt(finger: number, seen: { bottom: number; top: number }, list: { bottom: number; top: number }): number {
  "worklet";
  const down = Math.min(1, (finger - (seen.bottom - PULL_ROOM)) / PULL_ROOM);
  const up = Math.min(1, (seen.top + PULL_ROOM - finger) / PULL_ROOM);
  if (down > 0 && list.bottom > seen.bottom) return down * PULL_SPEED;
  if (up > 0 && list.top < seen.top) return -up * PULL_SPEED;
  return 0;
}
