// What a tapped notification means, and when the app asks for permission. Pure: tested in tests/notification-rules.test.mjs.

export type NotificationKind = "checkins" | "cheer" | "followers" | "people" | "restart" | "week";

export type NotificationTap =
  | { deviceId: string | null; open: "home" }
  | { open: "cheers" }
  | { open: "followers" }
  /** `cheer`: whom to cheer, `days`: for what, as the server told it. `now`: with the button on the notification; else the app asks first. */
  | { ask: boolean; cheer: string[]; days: string[]; now: boolean; open: "people" };

/**
 * `data` comes from outside the app: what can't be read opens Home. `sentToday`: only then does it cheer anybody.
 * Later the server would take the cheer for what they did since.
 */
export function readTap(data: unknown, action: string, sentToday = true): NotificationTap {
  const row = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (row.kind === "cheer") return { open: "cheers" };
  if (row.kind === "followers") return { open: "followers" };
  if (row.kind === "people" || row.kind === "checkins") {
    const cheer = (sentToday && Array.isArray(row.cheer) ? row.cheer : []).filter((id): id is string => typeof id === "string");
    const days = cheer.length > 0 && Array.isArray(row.days) ? row.days.filter((day): day is string => typeof day === "string") : [];
    const now = action === "cheer" && cheer.length > 0;
    // People has no button for a completed week. For today it has.
    return { ask: !now && row.kind === "people" && cheer.length > 0, cheer, days, now, open: "people" };
  }
  return { deviceId: typeof row.deviceId === "string" ? row.deviceId : null, open: "home" };
}

/**
 * The app asks once, when somebody opens Home and has a day: at the first start with notifications, or after
 * the first check-in.
 * Later there is only the page under Profile.
 */
export function shouldAsk(state: { asked: boolean; available: boolean; hasDays: boolean; permission: "allowed" | "refused" | "unasked" }) {
  return state.available && state.hasDays && !state.asked && state.permission === "unasked";
}
