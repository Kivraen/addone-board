// What the server answers a widget that asks without the app: the same boards the app would hand it.
// Runs in the edge function widget-content, as the bundle that tools/build-widget-content.mjs makes. Pure.

import { readFriendColor } from "@/lib/friend-color";
import { type WidgetBoard, type WidgetFriend, widgetTimeline } from "@/lib/home-widget";
import {
  type ClaimedOnboardingSessionRow,
  createDeviceMappingCache,
  type DeviceHistoryMetricRow,
  mapOwnedDevices,
  type OwnedMembershipWithDevice,
  type RuntimeSnapshotRow,
} from "@/lib/supabase/device-row-mapping";

type FriendRow = { board_id: string | null; color: number; day: string; name: string; tint?: string | null; user_id: string };

/** The answer of read_widget. */
export interface WidgetRows {
  cheers: FriendRow[];
  memberships: OwnedMembershipWithDevice[];
  metrics: DeviceHistoryMetricRow[];
  nudges: FriendRow[];
  sessions: ClaimedOnboardingSessionRow[];
  snapshots: RuntimeSnapshotRow[];
  timezone: string;
}

const friend = (row: FriendRow): WidgetFriend => ({ boardId: row.board_id, color: readFriendColor(row.color, row.tint), day: row.day, name: row.name, userId: row.user_id });

/** An unknown name would make every time fail. */
function knownZone(timezone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone;
  } catch {
    return "UTC";
  }
}

/** `ids`: the boards the app shows, in its order. Others are left out: the app knows which are hidden or not set up. */
export function widgetMoments(rows: WidgetRows, ids: readonly string[], now: Date): { boards: WidgetBoard[]; timestamp: number }[] {
  const { devices } = mapOwnedDevices({
    cache: createDeviceMappingCache(),
    claimedSessions: rows.sessions,
    currentUserName: "",
    memberships: rows.memberships,
    metrics: rows.metrics,
    snapshots: rows.snapshots,
  });
  const shown = ids.flatMap((id) => devices.find((device) => device.id === id) ?? []);
  // Then the widget goes on with what the app left: a habit can have moved to another board.
  if (shown.length === 0) return [];
  return widgetTimeline(shown, {
    friends: { cheers: rows.cheers.map(friend), nudges: rows.nudges.map(friend) },
    link: "",
    now,
    timezone: knownZone(rows.timezone),
  }).map(({ content, date }) => ({ boards: content.boards, timestamp: date.getTime() }));
}
