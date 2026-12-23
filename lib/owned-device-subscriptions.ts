// Which realtime channels keep the owned-device list fresh, as plain data.
//
// One owner (providers/cloud-realtime-provider.tsx) opens exactly what this plan lists, so the
// number of channels no longer depends on how many components use the device hooks.
//
// Two groups, kept apart because they have always had different gates and different lifetimes:
//
// - the user channel: one channel with `in` filters over the listed boards. It exists only once
//   the legal documents are accepted, and a membership change also re-checks the session.
// - the owned channels: a membership channel, one channel per owned device and one per owned
//   board, with `eq` filters. They exist as soon as the user is signed in, cover every fetched
//   board (also one that is hidden while it is being set up or removed) and the board history
//   tables, and the membership channel refreshes the list each time it (re)subscribes.
//
// Devices, snapshots and memberships are therefore still covered by both groups. That overlap
// is deliberate for now: which of the two filter styles actually delivers has only been read
// from code, never observed on a device, so neither is removed here.

export type DeviceListRefresh =
  /** Invalidate the device list and restart a fetch that is already running. */
  | "restart_in_flight"
  /** Invalidate the device list; a fetch that is already running is left to finish. */
  | "keep_in_flight";

export type OwnedDeviceChannelBinding = {
  filter: string;
  /** Also exchange the refresh token, so a session revoked by account deletion signs out. */
  revalidateSession: boolean;
  refresh: DeviceListRefresh;
  table: "board_habit_eras" | "board_weekly_target_changes" | "device_memberships" | "device_runtime_snapshots" | "devices";
};

export type OwnedDeviceChannelPlan = {
  bindings: OwnedDeviceChannelBinding[];
  name: string;
  /** Refresh the device list every time the channel reports SUBSCRIBED (first join and rejoin). */
  refreshOnSubscribed: DeviceListRefresh | null;
};

function sortedUnique(ids: Array<string | null | undefined>) {
  return Array.from(new Set(ids.filter((id): id is string => Boolean(id)))).sort();
}

export function subscriptionIdsKey(ids: Array<string | null | undefined>) {
  return sortedUnique(ids).join(",");
}

function idsFromKey(key: string) {
  return key.split(",").filter(Boolean);
}

/**
 * The user channel. `listedDeviceIdsKey` is `subscriptionIdsKey` of the listed boards.
 * `instanceId` must be new for every plan that gets opened (see planOwnedChannels).
 */
export function planUserChannel(params: {
  instanceId: string;
  legalAccepted: boolean;
  listedDeviceIdsKey: string;
  signedIn: boolean;
  userId: string | null | undefined;
}): OwnedDeviceChannelPlan | null {
  if (!params.signedIn || !params.legalAccepted || !params.userId) {
    return null;
  }

  const bindings: OwnedDeviceChannelBinding[] = [
    {
      filter: `user_id=eq.${params.userId}`,
      refresh: "restart_in_flight",
      revalidateSession: true,
      table: "device_memberships",
    },
  ];

  const deviceIds = idsFromKey(params.listedDeviceIdsKey);
  if (deviceIds.length > 0) {
    const idList = deviceIds.join(",");
    bindings.push(
      { filter: `id=in.(${idList})`, refresh: "restart_in_flight", revalidateSession: false, table: "devices" },
      {
        filter: `device_id=in.(${idList})`,
        refresh: "restart_in_flight",
        revalidateSession: false,
        table: "device_runtime_snapshots",
      },
    );
  }

  return { bindings, name: `addone-user:${params.userId}:${params.instanceId}`, refreshOnSubscribed: null };
}

/**
 * The owned channels. The keys are `subscriptionIdsKey` of every fetched board's device id and
 * board id.
 *
 * `instanceId` must be new for every plan that gets opened. A channel that was just removed
 * stays registered under its name until the server acknowledges the leave, and asking for that
 * name again returns the leaving channel, whose subscribe does nothing. Fresh names per run
 * keep a re-created channel from being silently dead.
 */
export function planOwnedChannels(params: {
  instanceId: string;
  ownedBoardIdsKey: string;
  ownedDeviceIdsKey: string;
  signedIn: boolean;
  userId: string | null | undefined;
}): OwnedDeviceChannelPlan[] {
  if (!params.signedIn || !params.userId) {
    return [];
  }

  const refresh: DeviceListRefresh = "keep_in_flight";
  const channels: OwnedDeviceChannelPlan[] = [
    {
      bindings: [
        { filter: `user_id=eq.${params.userId}`, refresh, revalidateSession: false, table: "device_memberships" },
      ],
      name: `owned-devices-memberships:${params.userId}:${params.instanceId}`,
      refreshOnSubscribed: refresh,
    },
  ];

  for (const deviceId of idsFromKey(params.ownedDeviceIdsKey)) {
    channels.push({
      bindings: [
        { filter: `id=eq.${deviceId}`, refresh, revalidateSession: false, table: "devices" },
        { filter: `device_id=eq.${deviceId}`, refresh, revalidateSession: false, table: "device_runtime_snapshots" },
      ],
      name: `owned-device-runtime:${deviceId}:${params.instanceId}`,
      refreshOnSubscribed: null,
    });
  }

  for (const boardId of idsFromKey(params.ownedBoardIdsKey)) {
    channels.push({
      bindings: [
        { filter: `board_id=eq.${boardId}`, refresh, revalidateSession: false, table: "board_habit_eras" },
        { filter: `board_id=eq.${boardId}`, refresh, revalidateSession: false, table: "board_weekly_target_changes" },
      ],
      name: `owned-board-history:${boardId}:${params.instanceId}`,
      refreshOnSubscribed: null,
    });
  }

  return channels;
}
