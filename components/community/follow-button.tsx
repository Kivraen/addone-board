import { type ReactNode, useState } from "react";

import { Button } from "@/components/ui/button";
import { useBoardChoice, useBoardVisibility, useCommunityActions, useFollowing } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { classifyCommunityError, FOLLOWED_FLASH_NOTICE, followShowsBoardCopy, followStatusMessage, isShown, UNFOLLOW_COPY } from "@/lib/community/rules";
import { askFirst, showToast } from "@/lib/dialog";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

function tell(title: string) {
  triggerPrimaryActionFailureHaptic();
  showToast(title, "error");
}

/** Following and unfollowing one person, with the questions that belong to it. */
export function useFollow(props: {
  isFollowing: boolean;
  /** Boards a follow would add, for the message at the limit. */
  boardCount?: number;
  name: string;
  userId: string;
}) {
  const { follow, unfollow } = useCommunityActions();
  const { entries } = useFollowing();
  const { choice } = useBoardChoice();
  // A follow also shows a board whose setup isn't finished, so the question counts it.
  const { allDevices, devices, hasLoaded } = useDevices();
  const { byDeviceId, isLoaded: isVisibilityLoaded } = useBoardVisibility(allDevices.map((device) => device.id));
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (busy) return;
    if (props.isFollowing) {
      if (!(await askFirst({ title: `Unfollow ${props.name}?`, body: UNFOLLOW_COPY, confirm: "Unfollow", destructive: true }))) return;
    } else {
      const hidden = allDevices.filter((device) => byDeviceId[device.id] && !isShown(byDeviceId[device.id].visibility));
      const isKnown = hasLoaded && isVisibilityLoaded;
      const notice = followShowsBoardCopy({
        appHabit: !hasLoaded || allDevices.some((device) => device.inApp),
        choice,
        hiddenBoard: hidden.some((device) => !device.inApp) ? "yes" : !isKnown ? "unknown" : hidden.length > 0 ? "habit" : "no",
        name: props.name,
      });
      if (notice && !(await askFirst({ ...notice, confirm: "Follow" }))) return;
    }

    setBusy(true);
    try {
      if (props.isFollowing) {
        await unfollow.mutateAsync(props.userId);
      } else {
        const status = await follow.mutateAsync(props.userId);
        const message = followStatusMessage(status, props.name, {
          following: entries.filter((entry) => entry.status === "following").length,
          adding: props.boardCount ?? 0,
        });
        if (message.tone === "error") {
          tell(message.text);
          return;
        }
        if (devices.some((device) => !device.inApp) && status !== "requested") showToast(FOLLOWED_FLASH_NOTICE);
      }
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      tell(classifyCommunityError(error).title);
    } finally {
      setBusy(false);
    }
  }

  return { busy, toggle };
}

/** The one follow button: the same on a board, a person and a follower. */
export function FollowButton(props: { compact?: boolean; isFollowing: boolean; boardCount?: number; name: string; userId: string }): ReactNode {
  const { busy, toggle } = useFollow(props);
  return (
    <Button
      accessibilityLabel={props.isFollowing ? `Following ${props.name}. Unfollow` : `Follow ${props.name}`}
      compact={props.compact}
      label={props.isFollowing ? "Following" : "Follow"}
      loading={busy}
      onPress={() => void toggle()}
      tone={props.isFollowing ? "secondary" : "primary"}
    />
  );
}
