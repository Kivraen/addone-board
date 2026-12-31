import { useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { PeopleHeading } from "@/components/community/people-cards";
import { Fold, FoldList } from "@/components/ui/fold";
import { CAN_HOLD, HoldList } from "@/components/ui/hold-list";
import { Press } from "@/components/ui/press";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { useFriendOrder, useNotHome } from "@/hooks/use-friend-order";
import { useFriendsBoards } from "@/hooks/use-friends-boards";
import { useTurn } from "@/hooks/use-turn";
import { announce } from "@/lib/announce";
import { useLocalDay } from "@/hooks/use-local-day";
import { withAlpha } from "@/lib/color";
import { askForBoard } from "@/lib/community/open-on-people";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { friendsHeight } from "@/lib/home-rest";
import { MOTION, timing } from "@/lib/motion";

import { LiftedProvider, TILE } from "./lifted";
import { keyOfBoard, PersonRows, type PersonWeek, ROW_END, ROW_START, useStillWeeks, WeekHeading, WeekRow, wouldMove } from "./week-list";

/** So many people stand here; the others come with a tap. */
const MOST = 8;
/** Away for so long, the list is sorted anew with what is read then. */
const AWAY_MS = 5 * 60_000;

/**
 * On Home, below my own board: how the people I follow do this week, with Cheer or Nudge for each habit. A tap on one
 * opens People at that board. Holding one lifts them all, as on the Home Screen of an iPhone, until "Done": they can be
 * moved, and taken off Home with the minus. Sorted anew each time Home is opened, and with a new day.
 * Nothing without anybody. Who was taken off Home isn't here.
 */
export function FriendsWeek({ covered, onHeight }: { /** So much of the page lies under the tabs. */ covered: number; /** About how high this is going to be; 0 without anybody. Not while the list is lifted: nothing moves under the hand. */ onHeight?: (height: number) => void }) {
  const router = useRouter();
  const isFocused = useIsFocused();
  const visit = useRef({ count: 0, isFocused });
  if (visit.current.isFocused !== isFocused) visit.current = { count: visit.current.count + (isFocused ? 1 : 0), isFocused };
  const { friends, readAt } = useFriendsBoards({ isShown: isFocused });
  const day = useLocalDay();
  const opened = `${visit.current.count} ${day}`;
  const { ids: mine, save, turn: sortBy } = useFriendOrder("home");
  const { isTurning, turn, turning } = useTurn();
  const [sort, setSort] = useState(0);
  // The app opens with the friends of the last time, or comes back with those of an hour ago. With the first answer
  // whoever needs something goes up, once, and from then on everybody stands still.
  const waitsSince = useRef(readAt === 0 ? 0 : Infinity);
  useEffect(() => {
    let left = Date.now();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") left = Date.now();
      else if (Date.now() - left > AWAY_MS) waitsSince.current = Date.now();
    });
    return () => subscription.remove();
  }, []);
  const { notHome, put } = useNotHome();
  const [isLifted, setIsLifted] = useState(false);
  /** Taken off since the list was lifted, for "Undo". */
  const [gone, setGone] = useState<{ name: string; userId: string }[]>([]);
  const finish = () => {
    setIsLifted(false);
    setGone([]);
  };
  // Sorted with everybody: whoever comes back with "Undo" stands where they stood.
  const weeks = useStillWeeks(friends, { mine, sort, visit: opened }).filter(({ userId }) => !notHome.includes(userId));
  useEffect(() => {
    // Not under the hand of somebody who puts them in order.
    if (isLifted || readAt <= waitsSince.current) return;
    waitsSince.current = Infinity;
    if (wouldMove(weeks, friends.filter(({ ownerUserId }) => !ownerUserId || !notHome.includes(ownerUserId)), mine)) turn(() => setSort((count) => count + 1));
    // Once for each answer that was waited for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLifted, readAt, turn]);
  const [showsAll, setShowsAll] = useState(false);
  const isShort = !showsAll && weeks.length > MOST + 1;
  const shown = isShort ? weeks.slice(0, MOST) : weeks;
  const height = friendsHeight(shown.map(({ boards }) => boards.length));
  // Before the screen is drawn: Home then opens in its place.
  useLayoutEffect(() => {
    if (!isLifted) onHeight?.(height);
  }, [height, isLifted, onHeight]);
  const heldAt = useRef(0);
  const open = (id: string) => {
    // A browser takes letting go of a row for a click on it.
    if (Date.now() - heldAt.current < 250) return;
    triggerNavigationHaptic();
    askForBoard(id);
    router.navigate("/friends");
  };
  const arrange = (userIds: string[]) => {
    // The others behind "Show all" stay in their order.
    save([...userIds, ...weeks.map(({ userId }) => userId).filter((userId) => !userIds.includes(userId))]);
  };
  const leave = ({ boards, userId }: PersonWeek) => {
    const name = boards[0].board.ownerName;
    triggerNavigationHaptic();
    put(userId, false);
    setGone((others) => [...others, { name, userId }]);
    // A screen reader takes them off without lifting the list first: here is the way back.
    setIsLifted(true);
    announce(`${name} is off Home`);
  };
  const undo = () => {
    const last = gone.at(-1);
    if (!last) return;
    triggerNavigationHaptic();
    put(last.userId, true);
    setGone(gone.slice(0, -1));
    announce(`${last.name} is on Home`);
  };
  useEffect(() => {
    if (!isFocused) return;
    return finish;
  }, [isFocused]);
  const renderPerson = (person: PersonWeek, isFirst: boolean, move: (by: number) => void) => {
    const { boards, top, userId } = person;
    return (
      <PersonRows isFirst={isFirst}>
        <FoldList
          items={boards}
          // The row with the face stays when their first board leaves: the next habit moves up into it. Another visit may
          // begin with another board, which then just stands there.
          keyOf={({ board }) => (board === boards[0].board ? `top ${top}` : keyOfBoard(board))}
          render={({ board, week }) => {
            // Not the place in the list: a row that is folding away still counts there.
            const of = boards.findIndex((one) => keyOfBoard(one.board) === keyOfBoard(board));
            return (
              <WeekRow
                board={board}
                goes={of < boards.length - 1}
                isLifted={isLifted}
                isMore={of > 0}
                isOld={readAt === 0}
                onLeave={of > 0 || !board.ownerUserId ? undefined : () => leave(person)}
                onMove={of > 0 || shown.length < 2 ? undefined : move}
                onOpen={() => open(board.id)}
                userId={userId}
                week={week}
              />
            );
          }}
          visit={opened}
        />
        <Fold>{boards.length > 1 ? <View style={{ height: 6 }} /> : null}</Fold>
      </PersonRows>
    );
  };
  // Whoever is taken off leaves their room free until "Done": at its end the page would else slide under the finger.
  const reduced = useReducedMotion();
  const room = useSharedValue(0);
  const high = useRef({ all: 0, end: 0, room: 0 });
  useEffect(() => {
    const { all, end } = high.current;
    high.current.room = isLifted ? all : 0;
    room.value = isLifted ? all : withTiming(all - end, timing(MOTION.move, reduced), (finished) => {
      // Not when the rows were lifted again in that moment.
      if (finished) room.value = 0;
    });
  }, [isLifted, reduced, room]);
  const keepsRoom = useAnimatedStyle(() => ({ minHeight: room.value }));
  // Somebody who took everybody off can still take that back.
  const isThere = weeks.length > 0 || isLifted;
  const end = weeks.length === 0 ? "Nobody is on Home now. “Show on Home” on a friend’s page brings them back." : gone.length > 0 ? "Off Home, but you still follow them." : !CAN_HOLD && weeks.length > 1 ? "Drag a face to move somebody." : null;
  return (
    <Fold above={OUT} calm>
      {isThere ? (
        <LiftedProvider isOn={isLifted}>
          <View style={{ paddingTop: OUT }}>
            <Animated.View style={[{ maxWidth: 640 }, keepsRoom]}>
              <View
                onLayout={({ nativeEvent }) => {
                  const now = high.current;
                  now.all = nativeEvent.layout.height;
                  if (!isLifted || now.all <= now.room) return;
                  now.room = now.all;
                  room.value = now.all;
                }}
                style={{ gap: 4 }}
              >
                <WeekHeading actions={<Actions last={gone.at(-1)?.name ?? null} onDone={() => (triggerNavigationHaptic(), finish())} onUndo={undo} />}>
                  <PeopleHeading>Friends this week</PeopleHeading>
                </WeekHeading>
                {/* While people change places, a tap meant for one would reach another. */}
                <Animated.View pointerEvents={isTurning ? "none" : "auto"} style={turning}>
                  <HoldList covered={covered} grip={isLifted && !CAN_HOLD ? ROW_START : 0} gripsLeft heldAt={heldAt} isLifted={isLifted} items={shown} keyOf={({ userId }) => userId} onHold={() => setIsLifted(true)} onSort={arrange} render={renderPerson} spares={ROW_END} surface={theme.colors.bgElevated} tile={TILE} visit={opened} />
                </Animated.View>
                <Fold>
                  {isLifted ? (
                    <View onLayout={({ nativeEvent }) => void (high.current.end = nativeEvent.layout.height)}>
                      {/* With the row that leaves, so that what is below goes one way only. */}
                      <Fold waits>
                        {end ? (
                          <View style={{ paddingTop: 10 }}>
                            <Swap id={end} isWide>
                              <Text style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{end}</Text>
                            </Swap>
                          </View>
                        ) : null}
                      </Fold>
                      <Fold>{mine && weeks.length > 1 ? <TextButton label="Sort automatically" onPress={() => (triggerNavigationHaptic(), turn(() => (sortBy(false), setSort((count) => count + 1))))} /> : null}</Fold>
                    </View>
                  ) : null}
                </Fold>
                {/* A finger that rests on a page in a browser is about to scroll, so there it takes a button. */}
                <Fold>{CAN_HOLD || isLifted ? null : <TextButton label="Arrange" onPress={() => (triggerNavigationHaptic(), setIsLifted(true))} />}</Fold>
                <Fold>{isShort ? <TextButton label={`Show all ${weeks.length}`} onPress={() => setShowsAll(true)} /> : null}</Fold>
              </View>
            </Animated.View>
          </View>
        </LiftedProvider>
      ) : null}
    </Fold>
  );
}

function TextButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Press accessibilityRole="button" onPress={onPress} style={{ minHeight: 44, justifyContent: "center", alignSelf: "flex-start" }}>
      <Text style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.2 }}>{label}</Text>
    </Press>
  );
}

/** Beside the heading while the list is put in order. */
function Actions({ last, onDone, onUndo }: { /** Who was taken off last. */ last: string | null; onDone: () => void; onUndo: () => void }) {
  return (
    <View style={{ flexDirection: "row", gap: 8 }}>
      <Swap end id={last ? "undo" : "none"}>{last ? <Pill accessibilityLabel={`Undo, ${last} is off Home`} label="Undo" onPress={onUndo} quiet /> : <View style={{ height: PILL }} />}</Swap>
      <Pill label="Done" onPress={onDone} />
    </View>
  );
}

const PILL = 32;
/** So far "Undo" and "Done" can stand out above the heading. */
const OUT = 8;

function Pill({ accessibilityLabel, label, onPress, quiet = false }: { accessibilityLabel?: string; label: string; onPress: () => void; quiet?: boolean }) {
  return (
    <Press accessibilityLabel={accessibilityLabel ?? label} accessibilityRole="button" feedback="push" hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }} onPress={onPress} style={{ height: PILL, justifyContent: "center", paddingHorizontal: 14, borderRadius: PILL / 2, borderCurve: "continuous", backgroundColor: quiet ? withAlpha(theme.colors.textPrimary, 0.1) : theme.colors.textPrimary }}>
      <Text maxFontSizeMultiplier={1.4} numberOfLines={1} style={{ color: quiet ? theme.colors.textPrimary : theme.colors.textInverse, fontSize: 14, lineHeight: 18, fontWeight: "600", letterSpacing: -0.15 }}>{label}</Text>
    </Press>
  );
}
