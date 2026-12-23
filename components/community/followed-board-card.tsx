// A board under Following. Live: it changes while the person is doing it.

import { useRouter, type Href } from "expo-router";
import { memo, useMemo } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { reportByMail } from "@/components/app/report-user-overflow";
import { BoardPhoto } from "@/components/board/board-photo";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { boardStatsForMode } from "@/lib/board-stats";
import { personRoute } from "@/lib/community/links";
import { openReportFor } from "@/lib/community/report-target";
import { showMenu } from "@/lib/dialog";
import { triggerNavigationHaptic } from "@/lib/haptics";
import type { SharedBoard } from "@/types/addone";

import { BoardCardHeader, BoardMetrics, OpensPerson } from "./community-board-card";
import { useFollow } from "./follow-button";
import { useShareBoard } from "./share-board";

export const FollowedBoardCard = memo(function FollowedBoardCard({
  board,
  canFollow,
  personHandle,
}: {
  board: SharedBoard;
  /** The community is on: this person can be unfollowed here. */
  canFollow: boolean;
  /** The owner's handle, when they have one: the board opens their page. */
  personHandle?: string | null;
}) {
  const router = useRouter();
  const cells = useMemo(() => buildBoardCells(board), [board]);
  const palette = useMemo(() => getMergedPalette(board.paletteId, board.customPalette), [board.customPalette, board.paletteId]);
  const stats = useMemo(() => boardStatsForMode(board), [board]);
  const picture = useShareBoard(board);
  const ownerUserId = board.ownerUserId ?? null;
  const follow = useFollow({ isFollowing: true, name: board.ownerName, userId: ownerUserId ?? "" });

  const openPerson = personHandle
    ? () => {
        triggerNavigationHaptic();
        router.push(personRoute(personHandle) as Href);
      }
    : undefined;

  function openMenu() {
    triggerNavigationHaptic();
    showMenu(board.ownerName, [
      { label: "Share as a picture", onPress: picture.share },
      ...(canFollow && ownerUserId ? [{ label: "Unfollow", onPress: () => void follow.toggle() }] : []),
      {
        destructive: true,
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

  const busy = picture.busy || follow.busy;
  return (
    <View style={{ gap: 14 }}>
      <BoardCardHeader
        action={
          <Pressable
            accessibilityLabel={`More for ${board.ownerName}`}
            accessibilityRole="button"
            disabled={busy}
            onPress={openMenu}
            style={({ pressed }) => ({ alignItems: "center", justifyContent: "center", width: 44, height: 44, marginRight: -10, opacity: pressed ? 0.5 : 1 })}
          >
            {busy ? <ActivityIndicator color={theme.colors.textSecondary} size="small" /> : <Icon color={theme.colors.textSecondary} name="more" size={20} />}
          </Pressable>
        }
        avatarUrl={board.ownerAvatarUrl}
        habitName={board.habitName}
        name={board.ownerName}
        onOpenPerson={openPerson}
      />
      <OpensPerson onPress={openPerson} style={{ gap: 14 }}>
        <BoardPhoto cells={cells} palette={palette} />
        <BoardMetrics stats={stats} />
      </OpensPerson>
      {picture.element}
    </View>
  );
});
