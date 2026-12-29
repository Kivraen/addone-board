// What a tapped notification means, and when the app asks for permission. Pure: tested in tests/notification-rules.test.mjs.

export type NotificationKind = "checkins" | "cheer" | "followers" | "nudge" | "nudged" | "people" | "restart" | "week";

export type NotificationTap =
  | { deviceId: string | null; open: "home" }
  | { open: "cheers" }
  | { open: "followers" }
  /**
   * `cheer`: whom to cheer, `days`: for what, as the server told it. `now`: with the button on the notification; else the app asks first.
   * `person`: the only one who checked in; their boards open.
   */
  | { ask: boolean; cheer: string[]; days: string[]; now: boolean; open: "people"; person: string | null };

/**
 * `data` comes from outside the app: what can't be read opens Home. `sentToday`: only then does it cheer anybody.
 * Later the server would take the cheer for what they did since.
 */
export function readTap(data: unknown, action: string, sentToday = true): NotificationTap {
  const row = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (row.kind === "cheer") return { open: "cheers" };
  if (row.kind === "followers") return { open: "followers" };
  if (row.kind === "people" || row.kind === "checkins") {
    const named = (Array.isArray(row.cheer) ? row.cheer : []).filter((id): id is string => typeof id === "string");
    const cheer = sentToday ? named : [];
    const days = cheer.length > 0 && Array.isArray(row.days) ? row.days.filter((day): day is string => typeof day === "string") : [];
    const now = action === "cheer" && cheer.length > 0;
    // `person` comes on its own, so that it is there without cheers, too. Messages from before it have only `cheer`.
    const only = typeof row.person === "string" ? row.person : named.length === 1 ? named[0] : null;
    // People has no button for a completed week. For today it has.
    return { ask: !now && row.kind === "people" && cheer.length > 0, cheer, days, now, open: "people", person: row.kind === "checkins" ? only : null };
  }
  return { deviceId: typeof row.deviceId === "string" ? row.deviceId : null, open: "home" };
}

/** AddOne is open when it arrives. Home tells of the week, of cheers and of nudges itself, but a nudge can't wait until somebody is there; the others would be lost: each is sent once. */
export function showsWhileOpen(data: unknown) {
  const kind = (typeof data === "object" && data !== null ? data : {}) as { kind?: unknown };
  return typeof kind.kind === "string" && ["checkins", "followers", "nudge", "nudged"].includes(kind.kind);
}

/**
 * The app asks once, when somebody opens Home and has a day: at the first start with notifications, or after
 * the first check-in.
 * Later there is only the page under Profile.
 */
export function shouldAsk(state: { asked: boolean; available: boolean; hasDays: boolean; permission: "allowed" | "refused" | "unasked" }) {
  return state.available && state.hasDays && !state.asked && state.permission === "unasked";
}
