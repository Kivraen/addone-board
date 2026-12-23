import { useBoardChoice, useCommunityMe } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { useFriendsRequestNotifications } from "@/hooks/use-friends-request-notifications";
import { shouldAskToShow } from "@/lib/community/rules";

/** The number on People: requests nobody has seen yet, and the one-time question about showing a board. */
export function usePeopleBadge() {
  const { sharingState } = useFriends();
  const { newPendingRequestCount } = useFriendsRequestNotifications(sharingState.pendingRequests);
  const { me } = useCommunityMe();
  const { choice } = useBoardChoice(Boolean(me?.available));
  return newPendingRequestCount + (shouldAskToShow(choice) ? 1 : 0);
}
