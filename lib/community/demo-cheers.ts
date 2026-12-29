// Cheers in the sample: the same invented people as under People.

import { CHEER_COLORS, type Cheers, type ReceivedCheer } from "@/lib/cheers";

import { demoAvatarUrl } from "./demo-avatars";

export function demoCheers(now = Date.now()): Cheers {
  const HOUR = 3_600_000;
  const cheer = (id: number, person: string, name: string, color: number, hours: number, more?: Partial<ReceivedCheer>) => ({
    at: new Date(now - hours * HOUR).toISOString(),
    avatarUrl: demoAvatarUrl(`demo-${person}`),
    boardId: null,
    canCheer: false,
    color: CHEER_COLORS[color],
    day: new Date(now - hours * HOUR).toISOString().slice(0, 10),
    handle: name.toLowerCase().replace(" ", ""),
    id: `demo-cheer-${id}`,
    name,
    seen: true,
    times: 1,
    userId: `demo-${person}`,
    week: false,
    ...more,
  });
  const daysAgo = (days: number) => new Date(now - days * 24 * HOUR).toISOString().slice(0, 10);
  const yesterday = daysAgo(1);
  return {
    available: true,
    mostADay: Infinity,
    received: [
      cheer(1, "jordan", "Jordan Park", 0, 0.2, { canCheer: true, day: yesterday, seen: false }),
      cheer(2, "emily", "Emily Chen", 1, 0.4, { day: yesterday, seen: false, times: 3 }),
      cheer(3, "morgan", "Morgan Lee", 3, 26),
      cheer(4, "jordan", "Jordan Park", 0, 75, { week: true }),
      // Somebody who cheers a lot is one line.
      cheer(5, "morgan", "Morgan Lee", 3, 76, { day: daysAgo(3), times: 5 }),
      cheer(6, "morgan", "Morgan Lee", 3, 100, { day: daysAgo(4), times: 2 }),
      cheer(7, "morgan", "Morgan Lee", 3, 125, { day: daysAgo(5) }),
    ],
    sent: [],
  };
}
