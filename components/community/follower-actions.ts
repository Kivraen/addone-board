import { type Href, useRouter } from "expo-router";
import { useState } from "react";

import { useCommunityActions } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { openReportFor } from "@/lib/community/report-target";
import { BLOCK_COPY, classifyCommunityError, nameWithHandle, removeFollowerCopy } from "@/lib/community/rules";
import { askFirst, showMenu } from "@/lib/dialog";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { sayProblem } from "@/lib/said";

/** Where it is said what became of it. */
export const followerPlace = (userId: string) => `follower ${userId}`;

export interface ActedOn {
  displayName: string;
  handle: string | null;
  userId: string;
}

/** What can be done with somebody in a list: remove them as a follower, report, block. */
export function useFollowerActions() {
  const router = useRouter();
  const { block, removeFollower } = useCommunityActions();
  const { devices } = useDevices();
  /** The person something is being done with. */
  const [busy, setBusy] = useState<string | null>(null);

  async function run(userId: string, action: () => Promise<unknown>) {
    setBusy(userId);
    try {
      await action();
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      sayProblem(followerPlace(userId), classifyCommunityError(error).title);
    } finally {
      setBusy(null);
    }
  }

  async function remove(person: ActedOn, isFollowing: boolean) {
    if (await askFirst({ title: `Remove ${nameWithHandle(person.displayName, person.handle)}?`, body: removeFollowerCopy(isFollowing, devices.length), confirm: "Remove", destructive: true })) {
      await run(person.userId, () => removeFollower.mutateAsync(person.userId));
    }
  }

  async function blockPerson(person: ActedOn) {
    if (await askFirst({ title: `Block ${nameWithHandle(person.displayName, person.handle)}?`, body: BLOCK_COPY, confirm: "Block", destructive: true })) {
      await run(person.userId, () => block.mutateAsync({ userId: person.userId }));
    }
  }

  function openMenu(person: ActedOn, { isFollower, isFollowing }: { isFollower: boolean; isFollowing: boolean }) {
    triggerNavigationHaptic();
    showMenu(person.displayName, [
      ...(isFollower ? [{ label: "Remove follower", onPress: () => void remove(person, isFollowing) }] : []),
      { label: "Report", onPress: () => router.push(openReportFor(person) as Href) },
      { destructive: true, label: "Block", onPress: () => void blockPerson(person) },
    ]);
  }

  return { busy, openMenu, remove };
}
