import { PropsWithChildren, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

import { useOwnedDeviceListOwner } from "@/hooks/use-devices";
import { AccentProvider } from "@/hooks/use-accent";
import { useAuth } from "@/hooks/use-auth";
import { useKeptFriends } from "@/hooks/use-kept-friends";
import { MyBoardsContext, useMyBoardsValue } from "@/hooks/use-my-boards";
import { usePeopleLive } from "@/hooks/use-people-live";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { boardAccent } from "@/lib/device-accent";
import {
  DeviceListRefresh,
  OwnedDeviceChannelPlan,
  planOwnedChannels,
  planUserChannel,
  subscriptionIdsKey,
} from "@/lib/owned-device-subscriptions";
import { coalesce } from "@/lib/coalesce";
import { getSupabaseClient } from "@/lib/supabase";

/** A board writes its device and its snapshot together, and two channels each report both. */
const SAME_CHANGE_MS = 40;

function isCancelledErrorLike(error: unknown) {
  if (error instanceof Error && error.name === "CancelledError") {
    return true;
  }

  if (typeof error === "object" && error !== null && "name" in error && (error as { name?: unknown }).name === "CancelledError") {
    return true;
  }

  return typeof error === "string" && error.includes("CancelledError");
}

function ignoreCancelledError(task: () => Promise<unknown>, label: string) {
  try {
    const promise = task();
    void promise.catch((error) => {
      if (isCancelledErrorLike(error)) {
        return;
      }

      console.warn(`[cloud-realtime] ${label} failed`, error);
    });
  } catch (error) {
    if (isCancelledErrorLike(error)) {
      return;
    }

    console.warn(`[cloud-realtime] ${label} failed`, error);
  }
}

type ChannelEffects = {
  refreshDevices: (refresh: DeviceListRefresh) => void;
  revalidateSession: () => void;
};

// Opens one planned channel. The plan (lib/owned-device-subscriptions.ts) says which tables and
// filters it listens to and what each change does.
function openPlannedChannel(supabase: SupabaseClient, plan: OwnedDeviceChannelPlan, effects: ChannelEffects) {
  let channel: RealtimeChannel = supabase.channel(plan.name);

  for (const binding of plan.bindings) {
    channel = channel.on(
      "postgres_changes",
      {
        event: "*",
        filter: binding.filter,
        schema: "public",
        table: binding.table,
      },
      () => {
        effects.refreshDevices(binding.refresh);
        if (binding.revalidateSession) {
          effects.revalidateSession();
        }
      },
    );
  }

  return channel;
}

/** On its own, because it asks for the number of my boards: the provider stands outside of what it provides itself. */
function KeptFriends() {
  useKeptFriends();
  return null;
}

/**
 * The single owner of the owned-device list's upkeep: the realtime channels that keep it fresh
 * and the clean-up of overlay state that no longer applies (via useOwnedDeviceListOwner). The
 * device hooks themselves open no channels, so nothing here multiplies with mounted screens.
 */
export function CloudRealtimeProvider({ children }: PropsWithChildren) {
  const { legalAcceptanceStatus, mode, status, user } = useAuth();
  const { activeDevice, allDevices, devices, hasLoaded, unfinishedSetup } = useOwnedDeviceListOwner();
  const myBoards = useMyBoardsValue({ allDevices, devices, hasLoaded, unfinishedSetup });
  const queryClient = useQueryClient();
  usePeopleLive();
  // Every effect run opens its channels under new names. A removed channel lingers under its
  // name until the leave is acknowledged, and re-using the name would hand back that leaving
  // channel, which never subscribes again.
  const ownerIdRef = useRef(Math.random().toString(16).slice(2, 8).padEnd(6, "0"));
  const channelRunRef = useRef(0);
  const nextInstanceId = () => {
    channelRunRef.current += 1;
    return `${ownerIdRef.current}-${channelRunRef.current}`;
  };
  const isCloudSignedIn = mode === "cloud" && status === "signedIn";
  const legalAccepted = legalAcceptanceStatus === "accepted";
  const userId = user?.id;
  const refreshDevices = useMemo(() => {
    const read = coalesce((restart) => {
      ignoreCancelledError(
        () => queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(userId) }, { cancelRefetch: restart }),
        "invalidate devices",
      );
    }, SAME_CHANGE_MS);
    return (refresh: DeviceListRefresh) => read(refresh === "restart_in_flight");
  }, [queryClient, userId]);

  // Stable string keys so the effects don't re-run on identity changes when
  // the device set is unchanged.
  const listedDeviceIdsKey = useMemo(() => subscriptionIdsKey(devices.map((device) => device.id)), [devices]);
  const ownedDeviceIdsKey = useMemo(
    () => (isCloudSignedIn ? subscriptionIdsKey(allDevices.map((device) => device.id)) : ""),
    [allDevices, isCloudSignedIn],
  );

  // The user channel: one channel, `in` filters over the listed boards, once legal is accepted.
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase || !userId) {
      return;
    }

    const plan = planUserChannel({
      instanceId: nextInstanceId(),
      legalAccepted,
      listedDeviceIdsKey,
      signedIn: isCloudSignedIn,
      userId,
    });
    if (!plan) {
      return;
    }

    // When our own membership rows change, the most likely cause is a
    // legitimate device reshuffle — but it can ALSO be the server-side
    // scrub that runs on account deletion (profiles blanked, memberships
    // dropped, sessions nuked). A refreshSession() call here forces the
    // Supabase JS client to exchange its refresh_token; if that token
    // was just nuked by the scrub, the exchange fails, the client emits
    // SIGNED_OUT, and auth-provider's teardown routes us to /sign-in.
    // On the normal path (device un-shared, friend removed, etc.) the
    // refresh succeeds and rotates the token — harmless.
    const channel = openPlannedChannel(supabase, plan, {
      refreshDevices,
      revalidateSession: () => {
        ignoreCancelledError(async () => {
          await supabase.auth.refreshSession();
        }, "revalidate session");
      },
    });

    channel.subscribe((channelStatus) => {
      if (channelStatus !== "SUBSCRIBED") {
        // Surface non-success states for diagnosis in dev. Self-heal poll
        // (devicesQuery.refetchInterval) keeps the cache fresh until the
        // channel recovers.
        if (__DEV__) {
          console.log(`[cloud-realtime] channel status: ${channelStatus}`);
        }
      }
    });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [isCloudSignedIn, legalAccepted, listedDeviceIdsKey, refreshDevices, userId]);

  // The owned channels: memberships and each owned device, from sign-in on.
  // These used to be opened by every mounted useDevices; they now exist once, here.
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase || !userId) {
      return;
    }

    const plans = planOwnedChannels({
      instanceId: nextInstanceId(),
      ownedDeviceIdsKey,
      signedIn: isCloudSignedIn,
      userId,
    });
    if (plans.length === 0) {
      return;
    }

    const channels = plans.map((plan) => {
      const channel = openPlannedChannel(supabase, plan, { refreshDevices, revalidateSession: () => undefined });
      const { refreshOnSubscribed } = plan;

      return refreshOnSubscribed
        ? channel.subscribe((channelStatus) => {
            if (channelStatus === "SUBSCRIBED") {
              refreshDevices(refreshOnSubscribed);
            }
          })
        : channel.subscribe();
    });

    return () => {
      for (const channel of channels) {
        void supabase.removeChannel(channel);
      }
    };
  }, [isCloudSignedIn, ownedDeviceIdsKey, refreshDevices, userId]);

  // The app takes the colour of the selected board, from the one place that always knows it.
  return (
    <MyBoardsContext value={myBoards}>
      {/* First, so that friends are there when the own boards bring up Home. */}
      <KeptFriends />
      <AccentProvider color={boardAccent(activeDevice)}>{children}</AccentProvider>
    </MyBoardsContext>
  );
}
