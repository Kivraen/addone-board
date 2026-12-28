// A board under Following, as a card or as one line. Live: it changes while the
// person is doing it.

import { useRouter, type Href } from "expo-router";
import { memo, useMemo } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { CheerButton } from "@/components/cheers/cheer-button";
import { reportByMail } from "@/components/app/report-user-overflow";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { boardStatsForMode } from "@/lib/board-stats";
import { personRoute } from "@/lib/community/links";
import { openReportFor } from "@/lib/community/report-target";
import { hasCheered } from "@/lib/cheers";
import { checkedInToday } from "@/lib/community/today";
import { showMenu } from "@/lib/dialog";
import { triggerNavigationHaptic } from "@/lib/haptics";
import type { SharedBoard } from "@/types/addone";

import { useFollow } from "./follow-button";
import { FriendCard, FriendLine } from "./people-cards";
import { useShareBoard } from "./share-board";

function useFollowedPerson(board: SharedBoard, handle: string | null) {
  const router = useRouter();
  const cells = useMemo(() => buildBoardCells(board), [board]);
  const palette = useMemo(() => getMergedPalette(board.paletteId, board.customPalette), [board.customPalette, board.paletteId]);
  const stats = useMemo(() => boardStatsForMode(board), [board]);
  return {
    avatarUrl: board.ownerAvatarUrl,
    cells,
    done: checkedInToday(board),
    habit: board.habitName,
    handle,
    name: board.ownerName,
    onOpen: handle
      ? () => {
          triggerNavigationHaptic();
          router.push(personRoute(handle) as Href);
        }
      : undefined,
    palette,
    stats,
  };
}

type FollowedBoardProps = {
  board: SharedBoard;
  /** The community is on: this person can be unfollowed here. */
  canFollow: boolean;
  /** The owner's handle, when they have one: the board opens their page. */
  personHandle: string | null;
};

function useFollowedMenu({ board, canFollow, personHandle }: FollowedBoardProps) {
  const router = useRouter();
  const picture = useShareBoard(board);
  const ownerUserId = board.ownerUserId ?? null;
  const follow = useFollow({ isFollowing: true, name: board.ownerName, userId: ownerUserId ?? "" });

  function openMenu() {
    triggerNavigationHaptic();
    showMenu(board.ownerName, [
      { label: "Show on my board", onPress: () => router.push(`/friends-board/${board.viewerMembershipId}` as Href) },
      { label: "Share as a picture", onPress: picture.share },
      ...(canFollow && ownerUserId ? [{ label: "Unfollow", onPress: () => void follow.toggle() }] : []),
      {
        label: "Report",
        onPress: () => {
          if (canFollow && ownerUserId) {
            router.push(openReportFor({ userId: ownerUserId, displayName: board.ownerName, handle: personHandle ?? null }) as Href);
          } else {
            void reportByMail({ context: `shared board "${board.habitName}" (board ${board.id})`, displayName: board.ownerName });
          }
        },
      },
    ]);
  }

  return { busy: picture.busy || follow.busy, element: picture.element, open: openMenu };
}

export const FollowedBoardCard = memo(function FollowedBoardCard(props: FollowedBoardProps) {
  const { board } = props;
  const person = useFollowedPerson(board, props.personHandle);
  const menu = useFollowedMenu(props);
  const { cheers } = useCheers();
  const userId = props.canFollow && cheers.available && person.done ? board.ownerUserId : null;
  return (
    <View>
      <FriendCard
        cheer={userId ? <CheerButton cheered={hasCheered(cheers, userId, board.logicalToday)} day={board.logicalToday} icon name={person.name} userId={userId} /> : null}
        action={
          <Pressable
            accessibilityLabel={`More for ${board.ownerName}`}
            accessibilityRole="button"
            disabled={menu.busy}
            onPress={menu.open}
            style={({ pressed }) => ({ alignItems: "center", justifyContent: "center", width: 44, height: 44, marginRight: -10, opacity: pressed ? 0.5 : 1 })}
          >
            {menu.busy ? <ActivityIndicator color={theme.colors.textSecondary} size="small" /> : <Icon color={theme.colors.textSecondary} name="more" size={20} />}
          </Pressable>
        }
        {...person}
      />
      {menu.element}
    </View>
  );
});

/** The same person as one line, for a long list. Holding it opens the card's menu; so does a tap when they have no page. */
export const FollowedBoardLine = memo(function FollowedBoardLine(props: FollowedBoardProps) {
  const person = useFollowedPerson(props.board, props.personHandle);
  const menu = useFollowedMenu(props);
  return (
    <View>
      <FriendLine {...person} onMore={menu.busy ? undefined : menu.open} />
      {menu.element}
    </View>
  );
});
