// A person I follow with their boards, as a card or as one line. Live: it
// changes while they are doing it.

import { useRouter, type Href } from "expo-router";
import { memo, type ReactNode, useMemo, useState } from "react";
import { ActivityIndicator, View } from "react-native";

import { FriendButton } from "@/components/nudges/friend-button";
import { reportByMail } from "@/components/app/report-user-overflow";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Said } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { useMyNudgeColor } from "@/hooks/use-my-color";
import { useNudgeLine } from "@/hooks/use-nudge-line";
import { useNudges } from "@/hooks/use-nudges";
import { lightOnBoard, showsNudge } from "@/lib/nudges";
import { buildBoardCells, getMergedPalette, todayCell } from "@/lib/board";
import { boardStatsForMode } from "@/lib/board-stats";
import { personRoute } from "@/lib/community/links";
import { openReportFor } from "@/lib/community/report-target";
import { hasCheered, timesCheered } from "@/lib/cheers";
import { withAlpha } from "@/lib/color";
import type { AskedBoard } from "@/lib/community/open-on-people";
import { checkedInToday, cheerOf, completedWeek } from "@/lib/community/today";
import { friendWeek, weekText } from "@/lib/community/week";
import { showMenu } from "@/lib/dialog";
import { triggerNavigationHaptic } from "@/lib/haptics";
import type { SharedBoard } from "@/types/addone";

import { followPlace, useFollow } from "./follow-button";
import { FriendCard, FriendLine, SmallFriendCard } from "./people-cards";
import { useShareBoard } from "./share-board";

function useWhoFollowed(board: SharedBoard, handle: string | null) {
  const router = useRouter();
  return {
    avatarUrl: board.ownerAvatarUrl,
    handle,
    name: board.ownerName,
    onOpen: handle
      ? () => {
          triggerNavigationHaptic();
          router.push(personRoute(handle, board.boardId) as Href);
        }
      : undefined,
  };
}

/** For the sheet that asks which boards to follow. */
export function followable(board: SharedBoard) {
  if (!board.boardId) return [];
  return [{ cells: buildBoardCells(board), habit: board.habitName, id: board.boardId, palette: getMergedPalette(board.paletteId, board.customPalette) }];
}

type FollowedPersonProps = {
  /** All of one person, at least one. */
  boards: SharedBoard[];
  /** The community is on: this person can be unfollowed here. */
  canFollow: boolean;
  /** Takes a board from a share code off the list. For when the community is off: with it on, Unfollow does. */
  onLeave?: (board: SharedBoard) => void;
  /** The board that stands for them. */
  front: string;
  /** Tapped on Home: this board comes to the front, whatever was in front before. */
  asked?: AskedBoard | null;
  /** The owner's handle, when they have one: the board opens their page. */
  personHandle: string | null;
};

/** The list of boards is made anew each time, the boards in it are not. */
function isSame(before: FollowedPersonProps, now: FollowedPersonProps) {
  return (
    before.asked?.at === now.asked?.at &&
    before.canFollow === now.canFollow &&
    before.front === now.front &&
    before.personHandle === now.personHandle &&
    before.boards.length === now.boards.length &&
    before.boards.every((board, index) => board === now.boards[index])
  );
}

/** `board`: the one in front. With more boards the menu names it. */
function useFollowedMenu({ board, boards, canFollow, onLeave, personHandle }: FollowedPersonProps & { board: SharedBoard }) {
  const router = useRouter();
  const picture = useShareBoard(board);
  const ownerUserId = board.ownerUserId ?? null;
  const follow = useFollow({ handle: personHandle, isFollowing: true, name: board.ownerName, userId: ownerUserId ?? "" });

  function openMenu() {
    triggerNavigationHaptic();
    showMenu(board.ownerName, [
      { label: boards.length > 1 ? `Show ${board.habitName} on my board` : "Show on my board", onPress: () => router.push(`/friends-board/${board.viewerMembershipId}` as Href) },
      { label: boards.length > 1 ? `Share ${board.habitName} as a picture` : "Share as a picture", onPress: picture.share },
      ...(canFollow && ownerUserId && (boards.length > 1 || follow.onlyThese)
        ? [{ label: "Choose boards", onPress: () => void follow.choose(board.boardId ?? null, { isMenu: true, known: () => boards.flatMap(followable) }) }]
        : []),
      ...(canFollow && ownerUserId ? [{ label: "Unfollow", onPress: () => void follow.end() }] : []),
      ...(!canFollow && onLeave && board.source !== "community" ? [{ label: boards.length > 1 ? `Remove ${board.habitName}` : "Remove", onPress: () => onLeave(board) }] : []),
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

/** What came of the menu stands under the card or the line. */
const MenuSaid = ({ board }: { board: SharedBoard }) => <Said of={[`share ${board.id}`, `leave ${board.id}`, followPlace(board.ownerUserId ?? "")]} side={20} top={10} />;

type Menu = Omit<ReturnType<typeof useFollowedMenu>, "element">;

/** Who has a page has everything there, and their card needs no menu: it isn't kept ready behind a hundred cards. */
function WithMenu({ children, ...props }: FollowedPersonProps & { board: SharedBoard; children: (menu: Menu) => ReactNode }) {
  const { element, ...menu } = useFollowedMenu(props);
  return (
    <>
      {children(menu)}
      {element}
    </>
  );
}

export const FollowedPersonCard = memo(function FollowedPersonCard(props: FollowedPersonProps) {
  const { asked } = props;
  const [picked, setPicked] = useState<string | null>(asked?.id ?? null);
  const [answered, setAnswered] = useState(asked?.at);
  if (asked && asked.at !== answered) {
    setAnswered(asked.at);
    setPicked(asked.id);
  }
  const placeOf = (id: string | null) => props.boards.findIndex((theirs) => theirs.id === id);
  // The one picked can have gone away.
  const here = Math.max(0, placeOf(picked) < 0 ? placeOf(props.front) : placeOf(picked));
  const board = props.boards[here];
  const who = useWhoFollowed(board, props.personHandle);
  const { nudges } = useNudges();
  const lineOf = useNudgeLine();
  const { cheers } = useCheers();
  const nudgeColor = useMyNudgeColor();
  const lights = useMemo(
    () =>
      props.boards.map((theirs) => ({
        cells: buildBoardCells(theirs),
        palette: getMergedPalette(theirs.paletteId, theirs.customPalette),
        stats: boardStatsForMode(theirs),
        today: todayCell(theirs),
      })),
    // Drawn again only with another list: the card isn't, while its boards are the same.
    [props.boards],
  );
  const boards = props.boards.map((theirs, of) => {
    const done = checkedInToday(theirs);
    const cheer = cheerOf(theirs);
    const about = cheer ?? theirs.logicalToday;
    const userId = props.canFollow && (cheers.available || showsNudge(nudges, theirs.boardId)) ? theirs.ownerUserId : null;
    return {
      ...lights[of],
      cheer: userId ? <FriendButton boardId={theirs.boardId} cheered={hasCheered(cheers, userId, about, theirs.boardId)} day={about} icon name={theirs.ownerName} ready={cheer !== null} userId={userId} /> : null,
      done,
      habit: theirs.habitName,
      id: theirs.id,
      nudge: lightOnBoard(nudges, theirs.boardId, done, nudgeColor),
      weekDone: !done && completedWeek(theirs) !== null,
      cheered: userId && cheer ? timesCheered(cheers, userId, cheer, theirs.boardId) : 0,
      ...lineOf(theirs.boardId, theirs.ownerUserId),
    };
  });
  const cardOf = (menu: Menu | null) => (
    <FriendCard
      {...who}
      action={
        // Everything else is on their page. Only without one it has to be here.
        !menu ? null : (
          <Press
            accessibilityLabel={`More for ${board.ownerName}`}
            accessibilityRole="button"
            disabled={menu.busy}
            hitSlop={4}
            onPress={menu.open}
            style={{ alignItems: "center", justifyContent: "center", width: 40, height: 40, borderRadius: 20, backgroundColor: withAlpha(theme.colors.textPrimary, 0.1) }}
          >
            {menu.busy ? <ActivityIndicator color={theme.colors.textPrimary} size="small" /> : <Icon color={theme.colors.textPrimary} name="more" size={19} />}
          </Press>
        )
      }
      boards={boards}
      index={here}
      onIndex={(next) => setPicked(props.boards[next].id)}
    />
  );
  return (
    <View>
      {who.onOpen ? cardOf(null) : <WithMenu {...props} board={board}>{cardOf}</WithMenu>}
      <MenuSaid board={board} />
    </View>
  );
}, isSame);

/** One of their boards as a small card. Everything else is on their page. */
export const FollowedBoardSmall = memo(function FollowedBoardSmall({ board, personHandle, saysHandle }: { board: SharedBoard; personHandle: string | null; /** Somebody else I follow has the same name. */ saysHandle: boolean }) {
  const who = useWhoFollowed(board, personHandle);
  const { nudges } = useNudges();
  const lineOf = useNudgeLine();
  const { cheers } = useCheers();
  const nudgeColor = useMyNudgeColor();
  const cells = useMemo(() => buildBoardCells(board), [board]);
  const palette = useMemo(() => getMergedPalette(board.paletteId, board.customPalette), [board.customPalette, board.paletteId]);
  const done = checkedInToday(board);
  const cheer = cheerOf(board);
  const about = cheer ?? board.logicalToday;
  const userId = cheers.available || showsNudge(nudges, board.boardId) ? board.ownerUserId : null;
  const cardOf = (menu: Menu | null) => (
    <SmallFriendCard
      {...who}
      onOpen={who.onOpen ?? (!menu || menu.busy ? undefined : menu.open)}
      board={{
        cells,
        cheer: userId ? <FriendButton boardId={board.boardId} cheered={hasCheered(cheers, userId, about, board.boardId)} day={about} habit={board.habitName} icon name={board.ownerName} ready={cheer !== null} userId={userId} /> : null,
        done,
        habit: board.habitName,
        id: board.id,
        nudge: lightOnBoard(nudges, board.boardId, done, nudgeColor),
        palette,
        stats: null,
        today: todayCell(board),
        weekDone: !done && completedWeek(board) !== null,
        cheered: userId && cheer ? timesCheered(cheers, userId, cheer, board.boardId) : 0,
        ...lineOf(board.boardId, board.ownerUserId),
      }}
      saysHandle={saysHandle}
      week={weekText(friendWeek(board))}
    />
  );
  return (
    <>
      {who.onOpen ? cardOf(null) : <WithMenu board={board} boards={[board]} canFollow front={board.id} personHandle={personHandle}>{cardOf}</WithMenu>}
      <MenuSaid board={board} />
    </>
  );
});

/** The same person as one line, for a long list. Holding it opens the card's menu; so does a tap when they have no page. */
export const FollowedPersonLine = memo(function FollowedPersonLine(props: FollowedPersonProps) {
  const board = props.boards.find((theirs) => theirs.id === props.front) ?? props.boards[0];
  const others = props.boards.filter((theirs) => theirs !== board);
  const who = useWhoFollowed(board, props.personHandle);
  const cells = useMemo(() => buildBoardCells(board), [board]);
  const palette = useMemo(() => getMergedPalette(board.paletteId, board.customPalette), [board.customPalette, board.paletteId]);
  const menu = useFollowedMenu({ ...props, board });
  return (
    <View>
      <FriendLine {...who} cells={cells} done={checkedInToday(board)} habit={board.habitName} onMore={menu.busy ? undefined : menu.open} others={others.map((other) => other.habitName)} palette={palette} />
      <MenuSaid board={board} />
      {menu.element}
    </View>
  );
}, isSame);
