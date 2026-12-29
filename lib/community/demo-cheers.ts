// Cheers in the sample: the same invented people as under People.

import type { Cheers, ReceivedCheer } from "@/lib/cheers";

import { demoAvatarUrl } from "./demo-avatars";

export function demoCheers(now = Date.now()): Cheers {
  const HOUR = 3_600_000;
  const cheer = (id: number, person: string, name: string, color: number, hours: number, more?: Partial<ReceivedCheer>) => ({
    at: new Date(now - hours * HOUR).toISOString(),
    avatarUrl: demoAvatarUrl(`demo-${person}`),
    boardId: null,
    canCheer: false,
    color,
    day: new Date(now - hours * HOUR).toISOString().slice(0, 10),
    handle: name.toLowerCase().replace(" ", ""),
    id: `demo-cheer-${id}`,
    name,
    seen: true,
    userId: `demo-${person}`,
    week: false,
    ...more,
  });
  const yesterday = new Date(now - 24 * HOUR).toISOString().slice(0, 10);
  return {
    available: true,
    received: [
      cheer(1, "jordan", "Jordan Park", 0, 0.2, { canCheer: true, day: yesterday, seen: false }),
      cheer(2, "emily", "Emily Chen", 1, 0.4, { day: yesterday, seen: false }),
      cheer(3, "morgan", "Morgan Lee", 3, 26),
      cheer(4, "jordan", "Jordan Park", 0, 75, { week: true }),
    ],
    sent: [],
  };
}
