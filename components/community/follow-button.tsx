import { type ReactNode, useState } from "react";
import { Alert } from "react-native";

import { useBoardChoice, useBoardVisibility, useCommunityActions, useFollowing } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { classifyCommunityError, followShowsBoardCopy, followStatusMessage, isShown, UNFOLLOW_COPY } from "@/lib/community/rules";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import { Button } from "./community-ui";

/** A yes or no question. Works in a browser too (lib/web-alert.web.ts). */
export function askFirst(copy: { title: string; body: string; confirm: string; destructive?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      copy.title,
      copy.body,
      [
        { style: "cancel", text: "Cancel", onPress: () => resolve(false) },
        { style: copy.destructive ? "destructive" : "default", text: copy.confirm, onPress: () => resolve(true) },
      ],
      { onDismiss: () => resolve(false) },
    );
  });
}

function tell(title: string) {
  triggerPrimaryActionFailureHaptic();
  Alert.alert(title);
}

/** The one follow button: the same on a board, a person and a follower. */
export function FollowButton(props: {
  compact?: boolean;
  isFollowing: boolean;
  /** Boards a follow would add, for the message at the limit. */
  boardCount?: number;
  name: string;
  userId: string;
}): ReactNode {
  const { follow, unfollow } = useCommunityActions();
  const { entries } = useFollowing();
  const { choice } = useBoardChoice();
  const { devices } = useDevices();
  const { byDeviceId, isLoaded: isVisibilityLoaded } = useBoardVisibility(devices.map((device) => device.id));
  const [busy, setBusy] = useState(false);

  async function press() {
    if (busy) return;
    if (props.isFollowing) {
      if (!(await askFirst({ title: `Unfollow ${props.name}?`, body: UNFOLLOW_COPY, confirm: "Unfollow", destructive: true }))) return;
    } else {
      const notice = followShowsBoardCopy({
        choice,
        hiddenBoard: Object.values(byDeviceId).some((board) => !isShown(board.visibility)) ? "yes" : isVisibilityLoaded ? "no" : "unknown",
        name: props.name,
      });
      if (notice && !(await askFirst({ ...notice, confirm: "Follow" }))) return;
    }

    setBusy(true);
    try {
      if (props.isFollowing) {
        await unfollow.mutateAsync(props.userId);
      } else {
        const message = followStatusMessage(await follow.mutateAsync(props.userId), props.name, {
          following: entries.filter((entry) => entry.status === "following").length,
          adding: props.boardCount ?? 0,
        });
        if (message.tone === "error") {
          tell(message.text);
          return;
        }
      }
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      tell(classifyCommunityError(error).title);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      accessibilityLabel={props.isFollowing ? `Following ${props.name}. Unfollow` : `Follow ${props.name}`}
      compact={props.compact}
      label={props.isFollowing ? "Following" : "Follow"}
      loading={busy}
      onPress={() => void press()}
      tone={props.isFollowing ? "secondary" : "primary"}
    />
  );
}
