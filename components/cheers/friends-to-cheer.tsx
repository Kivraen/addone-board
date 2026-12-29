import { useRouter, type Href } from "expo-router";
import { Text, View } from "react-native";

import { Avatar } from "@/components/community/community-ui";
import { useStacked } from "@/components/community/people-cards";
import { DialogHeading } from "@/components/ui/dialog-content";
import { Fold } from "@/components/ui/fold";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { type FriendToCheer, useFriendsToCheer } from "@/hooks/use-friends-to-cheer";
import { hasCheered, whomToCheer } from "@/lib/cheers";
import { withAlpha } from "@/lib/color";
import { personRoute } from "@/lib/community/links";
import { showSheet } from "@/lib/dialog";
import { HOLDS_A_NAME } from "@/lib/measure";

import { CheerButton } from "./cheer-button";
import { CheeredFace } from "./cheered-face";

const FACES = 3;

function FriendRow({ friend, isFirst, onOpen, ready }: { friend: FriendToCheer; isFirst: boolean; onOpen: () => void; ready: boolean }) {
  const { cheers } = useCheers();
  const stacked = useStacked();
  const { board, handle, userId } = friend;
  const cheered = hasCheered(cheers, userId, board.logicalToday, board.boardId);
  return (
    <View style={{ minHeight: 68, flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: stacked ? 4 : 12, paddingVertical: stacked ? 12 : 0, borderTopWidth: isFirst ? 0 : 1, borderColor: withAlpha(theme.colors.textPrimary, 0.08) }}>
      <Press
        {...HOLDS_A_NAME}
        accessibilityHint={handle ? "Opens their page" : undefined}
        accessibilityLabel={`${board.ownerName}, ${board.habitName}`}
        accessibilityRole={handle ? "button" : undefined}
        disabled={!handle}
        onPress={onOpen}
        style={{ flex: stacked ? undefined : 1, minWidth: 0, minHeight: 60, flexDirection: "row", alignItems: "center", gap: 12 }}
      >
        <CheeredFace cheered={cheered} size={44}>
          <Avatar name={board.ownerName} size={44} url={board.ownerAvatarUrl} />
        </CheeredFace>
        <View style={{ flexShrink: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.textPrimary, fontSize: 16, lineHeight: 21, fontWeight: "600", letterSpacing: -0.3 }}>{board.ownerName}</Text>
            {handle ? <Icon color={theme.colors.textTertiary} name="chevron" size={12} /> : null}
          </View>
          <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{board.habitName}</Text>
        </View>
      </Press>
      <View style={{ alignSelf: stacked ? "flex-start" : "center" }}>
        <CheerButton boardId={board.boardId} cheered={cheered} day={board.logicalToday} habit={board.habitName} name={board.ownerName} ready={ready} userId={userId} />
      </View>
    </View>
  );
}

/**
 * The rows stand as the list was opened, so a cheer or a new check-in moves nobody under a finger. Who can't be
 * cheered any more (undone, the day is over, not followed now) turns grey.
 */
function FriendRows({ friends, onOpen }: { friends: FriendToCheer[]; onOpen: (friend: FriendToCheer) => void }) {
  const { all } = useFriendsToCheer({ isShown: true });
  return (
    <View>
      {friends.map((friend, index) => (
        <FriendRow
          friend={friend}
          isFirst={index === 0}
          key={friend.board.id}
          onOpen={() => onOpen(friend)}
          ready={all.some(({ board }) => board.boardId === friend.board.boardId && board.logicalToday === friend.board.logicalToday)}
        />
      ))}
    </View>
  );
}

/** Home: who checked in today and waits for a cheer. A tap opens the list. Nothing when there is nobody. */
export function FriendsToCheer({ isShown, top = 0 }: { isShown: boolean; /** The space above it, when it is there. */ top?: number }) {
  const router = useRouter();
  const { all, left } = useFriendsToCheer({ isShown });
  const text = left.length > 0 ? `Cheer ${whomToCheer(left.map(({ board, userId }) => ({ name: board.ownerName, userId })))}` : "";

  function open() {
    let chosen: FriendToCheer | null = null;
    showSheet(
      "Checked in today",
      (close) => (
        <View style={{ gap: 14 }}>
          <DialogHeading>Checked in today</DialogHeading>
          <FriendRows
            friends={all}
            onOpen={(friend) => {
              chosen = friend;
              close();
            }}
          />
        </View>
      ),
      // Once the sheet has left: iOS opens no page below it.
      () => {
        if (chosen?.handle) router.push(personRoute(chosen.handle, chosen.board.boardId) as Href);
      },
    );
  }

  // One face for each person.
  const faces = left.filter((friend, index) => left.findIndex(({ userId }) => userId === friend.userId) === index).slice(0, FACES);
  return (
    <Fold>
      {left.length > 0 ? (
        <Press
          {...HOLDS_A_NAME}
          accessibilityHint="Shows who checked in today"
          accessibilityLabel={text}
          accessibilityRole="button"
          onPress={open}
          style={{ minHeight: 54, marginTop: top, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 10, paddingRight: 14, paddingVertical: 8, borderRadius: 20, borderCurve: "continuous", backgroundColor: withAlpha(theme.colors.textPrimary, 0.07) }}
        >
          <View style={{ flexDirection: "row" }}>
            {faces.map(({ board, userId }, index) => (
              <View key={userId} style={{ marginLeft: index ? -17 : 0, borderRadius: 17, padding: 2, backgroundColor: theme.colors.bgBase, zIndex: FACES - index }}>
                <Avatar name={board.ownerName} size={30} url={board.ownerAvatarUrl} />
              </View>
            ))}
          </View>
          <Text maxFontSizeMultiplier={1.6} numberOfLines={2} style={{ flex: 1, color: theme.colors.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 }}>{text}</Text>
          <Icon color={theme.colors.textSecondary} name="chevron" size={14} />
        </Press>
      ) : null}
    </Fold>
  );
}
