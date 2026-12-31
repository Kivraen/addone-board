import { Image } from "expo-image";
import { useEffect, useMemo } from "react";

import { useBlockedPeople, useCommunityMe, useFollowers, useFollowing, usePeopleGate, usePrefetchEveryone } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";

/** After the first tab has drawn itself. */
const EVERYONE_AFTER_MS = 1_500;

/** Reads what People shows while another tab is open, so it opens complete. Faces too. */
export function usePeopleAhead() {
  const { state } = usePeopleGate();
  const isAvailable = useCommunityMe().me?.available === true;
  const hasCommunity = isAvailable && state === "open";
  // Profile has a row for them only when there are any: read there, it would push what stands below it down.
  useBlockedPeople(isAvailable);
  useFollowing(hasCommunity);
  useFollowers(hasCommunity, { poll: false });
  const { sharedBoards } = useFriends({ live: false });

  const faces = useMemo(
    () => [...new Set(sharedBoards.map((board) => board.ownerAvatarUrl).filter((url): url is string => Boolean(url?.startsWith("http"))))].join("\n"),
    [sharedBoards],
  );
  useEffect(() => {
    if (faces) void Image.prefetch(faces.split("\n")).catch(() => undefined);
  }, [faces]);

  const prefetchEveryone = usePrefetchEveryone();
  useEffect(() => {
    if (!hasCommunity) return;
    const timer = setTimeout(prefetchEveryone, EVERYONE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [hasCommunity, prefetchEveryone]);
}
