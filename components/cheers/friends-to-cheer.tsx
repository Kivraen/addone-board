import { useRouter, type Href } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";

import { Avatar } from "@/components/community/community-ui";
import { useStacked } from "@/components/community/people-cards";
import { NudgeButton } from "@/components/nudges/nudge-button";
import { NudgeComposer } from "@/components/nudges/nudge-sheet";
import { Appear } from "@/components/ui/appear";
import { DialogHeading } from "@/components/ui/dialog-content";
import { FadeInPlace } from "@/components/ui/fade-in-place";
import { Fold } from "@/components/ui/fold";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { type FriendToCheer, useFriendsToCheer, useRefreshFriendsToCheer } from "@/hooks/use-friends-to-cheer";
import { useNudgeLine } from "@/hooks/use-nudge-line";
import { useNudges } from "@/hooks/use-nudges";
import { announce } from "@/lib/announce";
import { hasCheered, whomToCheer } from "@/lib/cheers";
import { withAlpha } from "@/lib/color";
import { personRoute } from "@/lib/community/links";
import { checkedInToday, cheerOf } from "@/lib/community/today";
import { openNudge, type OpenNudge, sentToday } from "@/lib/nudges";
import { showSheet } from "@/lib/dialog";
import { HOLDS_A_NAME } from "@/lib/measure";

import { CheerButton, type CheerMessage } from "./cheer-button";
import { CheeredFace } from "./cheered-face";

/** With three, a long name goes into a second line on most phones. */
const FACES = 2;
/** In place of the habit, so that no row moves. */
const MESSAGES: Record<CheerMessage, string> = { failed: "Not sent. Try again", gone: "No check-in now", many: "Too many for now. Try later", nothing: "Can't be cheered now" };

function FriendRow({ friend, isFirst, onNudge, onOpen, ready }: { friend: FriendToCheer; isFirst: boolean; onNudge: () => void; onOpen: () => void; ready: boolean }) {
  const { board, handle, userId } = friend;
  const { cheers } = useCheers();
  const { nudges } = useNudges();
  const to = openNudge(nudges, board.boardId) ?? null;
  const stacked = useStacked();
  const about = cheerOf(board) ?? board.logicalToday;
  const cheered = ready && hasCheered(cheers, userId, about, board.boardId);
  const nudged = sentToday(nudges, board.boardId);
  const isNudge = !ready && (to !== null || nudged);
  const told = useNudgeLine()(board.boardId).says;
  const [message, setMessage] = useState<CheerMessage | null>(null);
  const refresh = useRefreshFriendsToCheer();
  // What is true by now: the check-in may be back or gone, and "Cheered" on the button says enough, unless one more couldn't be sent.
  const shown = message === null ? null : message === "failed" || message === "many" ? message : cheered ? null : !ready ? "gone" : message === "gone" ? null : message;
  const say = (next: CheerMessage | null) => {
    setMessage(next);
    if (next) announce(MESSAGES[next]);
    if (next === "nothing") void refresh();
  };
  return (
    <View style={{ minHeight: 68, flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: stacked ? 4 : 12, paddingVertical: stacked ? 12 : 0, borderTopWidth: isFirst ? 0 : 1, borderColor: withAlpha(theme.colors.textPrimary, 0.08) }}>
      <Press
        {...HOLDS_A_NAME}
        accessibilityHint={handle ? "Opens their page" : undefined}
        accessibilityLabel={`${board.ownerName}, ${board.habitName}${shown ? `. ${MESSAGES[shown]}` : ""}`}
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
          <Text numberOfLines={shown ? 2 : 1} style={{ color: shown === "failed" ? theme.colors.statusErrorMuted : theme.colors.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{shown ? MESSAGES[shown] : isNudge && told ? told.split(" · ")[0] : board.habitName}</Text>
        </View>
      </Press>
      <View style={{ alignSelf: stacked ? "flex-start" : "center" }}>
        <Swap end={!stacked} id={isNudge ? "nudge" : "cheer"} start={stacked}>
          {isNudge ? (
            <NudgeButton boardId={board.boardId} habit={board.habitName} name={board.ownerName} onWrite={onNudge} to={to} />
          ) : (
            <CheerButton boardId={board.boardId} cheered={cheered} day={about} habit={board.habitName} name={board.ownerName} onMessage={say} ready={ready} userId={userId} />
          )}
        </Swap>
      </View>
    </View>
  );
}

/**
 * The rows stand as the list was opened, so a cheer or a new check-in moves nobody under a finger. Who can't be
 * cheered any more (undone, the day is over, not followed now) turns grey. A nudge is written in place of the list;
 * then the list is back, and the button tells what becomes of it.
 */
function FriendRows({ friends, onOpen, title }: { title: string; friends: FriendToCheer[]; onOpen: (friend: FriendToCheer) => void }) {
  const { all } = useFriendsToCheer({ isShown: true });
  const { nudges } = useNudges();
  const [writesTo, setWritesTo] = useState<OpenNudge | null>(null);
  if (writesTo) {
    return (
      <Appear>
        <NudgeComposer
          onDone={() => setWritesTo(null)}
          to={writesTo}
        />
      </Appear>
    );
  }
  return (
    <View style={{ gap: 14 }}>
      <DialogHeading>{title}</DialogHeading>
      <View>
        {friends.map((friend, index) => {
          // As their board is now: today can be taken back while the week stays complete.
          const now = all.find(({ board }) => board.boardId === friend.board.boardId && board.logicalToday === friend.board.logicalToday);
          return (
            <FriendRow
              friend={now ?? friend}
              isFirst={index === 0}
              key={friend.board.id}
              onNudge={() => setWritesTo(openNudge(nudges, friend.board.boardId) ?? null)}
              onOpen={() => onOpen(friend)}
              ready={now !== undefined}
            />
          );
        })}
      </View>
    </View>
  );
}

/** Home: who needs a nudge today, and who checked in or completed the week and waits for a cheer. A tap opens the list. Nothing when there is nobody. */
export function FriendsToCheer({ hasPlace = false, isShown, top = 0 }: { /** Its place is kept free, so nothing has to make room. */ hasPlace?: boolean; isShown: boolean; /** The space above it, when it is there. */ top?: number }) {
  const router = useRouter();
  const { all, left: toCheer, nudged: waiting, toNudge } = useFriendsToCheer({ isShown });
  // Those I nudged stay until they check in; the line names them once nobody else needs anything.
  const isDone = toNudge.length + toCheer.length === 0;
  const left = isDone ? waiting : [...toNudge, ...toCheer];
  const names = (friends: FriendToCheer[]) => whomToCheer(friends.map(({ board, userId }) => ({ name: board.ownerName, userId })));
  const text = isDone && waiting.length > 0 ? `You nudged ${names(waiting)}` : [toNudge.length > 0 ? `Nudge ${names(toNudge)}` : "", toCheer.length > 0 ? `${toNudge.length > 0 ? "cheer" : "Cheer"} ${names(toCheer)}` : ""].filter(Boolean).join(", ");
  const title = toNudge.length + waiting.length === 0 && all.every(({ board }) => checkedInToday(board)) ? "Checked in today" : "Your friends today";

  function open() {
    let chosen: FriendToCheer | null = null;
    showSheet(
      title,
      (close) => (
        <FriendRows
          friends={[...toNudge, ...waiting, ...all]}
          onOpen={(friend) => {
            chosen = friend;
            close();
          }}
          title={title}
        />
      ),
      // Once the sheet has left: iOS opens no page below it.
      () => {
        if (chosen?.handle) router.push(personRoute(chosen.handle, chosen.board.boardId) as Href);
      },
    );
  }

  // One face for each person.
  const faces = left.filter((friend, index) => left.findIndex(({ userId }) => userId === friend.userId) === index).slice(0, FACES);
  const line =
    left.length > 0 ? (
      <Press
        {...HOLDS_A_NAME}
        accessibilityHint="Shows your friends today"
        accessibilityLabel={text}
        accessibilityRole="button"
        onPress={open}
        style={{ minHeight: 54, marginTop: top, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 10, paddingRight: 14, paddingVertical: 8, borderRadius: 20, borderCurve: "continuous", backgroundColor: withAlpha(theme.colors.textPrimary, 0.07) }}
      >
        <View style={{ flexDirection: "row" }}>
          {faces.map(({ board, userId }, index) => (
            <View key={userId} style={{ marginLeft: index ? -10 : 0, borderRadius: 17, padding: 2, backgroundColor: theme.colors.bgBase, zIndex: FACES - index }}>
              <Avatar name={board.ownerName} size={30} url={board.ownerAvatarUrl} />
            </View>
          ))}
        </View>
        <Text maxFontSizeMultiplier={1.6} numberOfLines={2} style={{ flex: 1, color: theme.colors.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 }}>{text}</Text>
        <Icon color={theme.colors.textSecondary} name="chevron" size={14} />
      </Press>
    ) : null;
  return hasPlace ? <FadeInPlace>{line}</FadeInPlace> : <Fold calm>{line}</Fold>;
}
