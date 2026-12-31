import { type ReactNode, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import Animated, { Easing, interpolate, interpolateColor, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useBoardChoice, useBoardVisibility, useCommunityActions, useFollowers, useFollowing, useIsStillMe, useReadBoardsOf, useReadFollowing } from "@/hooks/use-community";
import { useMyBoards } from "@/hooks/use-my-boards";
import { withAlpha } from "@/lib/color";
import { type FollowChoice, followsFront } from "@/lib/community/follow-choice";
import { classifyCommunityError, FOLLOWED_FLASH_NOTICE, followShowsBoardCopy, followStatusMessage, isShown, UNFOLLOW_COPY } from "@/lib/community/rules";
import { byHabit } from "@/lib/community/today";
import type { CommunityBoard, FollowingEntry, FollowStatus } from "@/lib/community/types";
import { askFirst } from "@/lib/dialog";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { hush, say, sayProblem } from "@/lib/said";

import { lightsOf } from "./community-board-card";
import { askWhichBoards, type FollowableBoard } from "./follow-sheet";

/** Where it is said what became of a follow. `row`: on the rows at the end of a person's page, each for itself. */
export const followPlace = (userId: string, row: "choose" | "end" | null = null) => `follow ${row ?? ""} ${userId}`;

const WAIT_FOR_BOARDS_MS = 3000;
const SHAPE_MS = 260;
const FADE_MS = 180;
const SPINNER_AFTER_MS = 300;
// Worked out here: on an iPhone an animated style can't call an ordinary function.
const PILL_COLOR = theme.colors.control;
const ROUND_COLOR = withAlpha(theme.colors.textPrimary, 0.1);
const PILL_HEIGHT = 34;
const ROUND = 40;
const MIDDLE = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" } as const;

/** For the sheet that asks which boards to follow. */
export function asFollowable(board: CommunityBoard): FollowableBoard {
  return { ...lightsOf(board), id: board.boardId };
}

type Now = ReturnType<typeof followedOf>;

interface Followed {
  handle: string | null;
  /** As the page around it knows it, until the list of who I follow is read. */
  isFollowing: boolean;
  name: string;
  /** The page around it has the switch for my board's flashes, so nobody has to be told where it is. */
  showsFlashes?: boolean;
  /** Rows of their own ask here, not a button beside the name. */
  isRows?: boolean;
  userId: string;
}

function followedOf(entries: FollowingEntry[], userId: string) {
  const following = entries.filter((entry) => entry.status === "following");
  const theirs = following.filter((entry) => entry.ownerUserId === userId);
  return {
    /** All I follow, of everyone. */
    count: following.length,
    followed: theirs.flatMap((entry) => entry.boardId ?? []),
    isFollowing: theirs.length > 0,
    onlyThese: theirs.some((entry) => entry.onlyThese),
    /** They see my boards already. A share code alone doesn't do that. */
    showsMine: theirs.some((entry) => entry.source === "community"),
  };
}

/** What I follow of one person now. */
export function useFollowed({ isFollowing, userId }: Pick<Followed, "isFollowing" | "userId">) {
  const following = useFollowing();
  const { entries, isLoaded } = following;
  const now = followedOf(entries, userId);
  return {
    ...now,
    isFollowing: isLoaded ? now.isFollowing : isFollowing,
    isLoaded,
    get readAt() {
      return following.readAt;
    },
  };
}

/** They follow me too. */
export function useFollowsMe(userId: string | null) {
  const { followers } = useFollowers(true, { poll: false });
  return userId !== null && followers.some((entry) => entry.followerUserId === userId);
}

/** What the round button says to a screen reader: two people when it goes both ways, one with a check when only I follow. */
export const connectedLabel = (name: string, followsMe: boolean) => (followsMe ? `You and ${name} follow each other` : `Following ${name}`);

/** Following one person, some of their boards, or no longer, with the questions that belong to it. */
export function useFollow(props: Followed) {
  const { follow, followBoards, unfollow } = useCommunityActions();
  const readBoards = useReadBoardsOf();
  const readFollowing = useReadFollowing();
  const isStillMe = useIsStillMe();
  const followed = useFollowed(props);
  const { onlyThese } = followed;
  const { choice } = useBoardChoice();
  // A follow also shows a board whose setup isn't finished, so the question counts it.
  const { all: allDevices, hasLoaded, hasReal } = useMyBoards();
  const { byDeviceId, isLoaded: isVisibilityLoaded } = useBoardVisibility(allDevices.map((device) => device.id));
  const [busy, setBusy] = useState(false);
  const [isReading, setIsReading] = useState(false);
  // One question at a time, from the tap to the answer.
  const isAsking = useRef(false);
  const place = useRef(followPlace(props.userId));
  const from = (row: "choose" | "end") => {
    place.current = followPlace(props.userId, props.isRows ? row : null);
    hush(place.current);
  };
  function tell(title: string) {
    triggerPrimaryActionFailureHaptic();
    sayProblem(place.current, title);
  }
  // What was just chosen, until the list of who I follow has it: `since` is when it was saved.
  const [chosen, setChosen] = useState<{ choice: FollowChoice; since: number | null } | null>(null);
  const next = chosen && (chosen.since === null || followed.readAt < chosen.since) ? chosen.choice : null;

  async function once(ask: () => Promise<unknown>) {
    if (isAsking.current) return;
    isAsking.current = true;
    try {
      await ask();
    } finally {
      isAsking.current = false;
    }
  }

  function notice(now: Now) {
    if (now.showsMine) return null;
    const hidden = allDevices.filter((device) => byDeviceId[device.id] && !isShown(byDeviceId[device.id].visibility));
    const isKnown = hasLoaded && isVisibilityLoaded;
    return followShowsBoardCopy({
      appHabit: !hasLoaded || allDevices.some((device) => device.inApp),
      choice,
      hiddenBoard: hidden.some((device) => !device.inApp) ? "yes" : !isKnown ? "unknown" : hidden.length > 0 ? "habit" : "no",
      name: props.name,
    });
  }

  async function run<T>(action: () => Promise<T>): Promise<T | null> {
    setBusy(true);
    try {
      return await action();
    } catch (error) {
      tell(classifyCommunityError(error).title);
      return null;
    } finally {
      setBusy(false);
    }
  }

  /** The button shows it at the tap, and goes back if it isn't saved. */
  async function show<T>(choice: FollowChoice, action: () => Promise<T>, isSaved: (answer: T) => boolean = () => true) {
    const since = Date.now();
    setChosen({ choice, since: null });
    triggerPrimaryActionSuccessHaptic();
    const answer = (await isStillMe().catch(() => false)) ? await run(action) : null;
    setChosen(answer !== null && isSaved(answer) ? { choice, since } : null);
    return answer;
  }

  async function start(now: Now, choice: FollowChoice, adding: number, action: () => Promise<{ isShort?: boolean; status: FollowStatus }>) {
    const isNew = !now.isFollowing;
    const told = (status: FollowStatus) => followStatusMessage(status, props.name, { following: now.count, adding });
    const answer = await show(choice, action, ({ isShort, status }) => !isShort && status !== "requested" && told(status).tone === "success");
    if (!answer) return;
    const { isShort, status } = answer;
    const message = told(status);
    if (message.tone === "error") {
      tell(message.text);
      return;
    }
    if (isShort) {
      tell("Not all of them could be followed.");
      return;
    }
    if (isNew && !props.showsFlashes && hasReal && status !== "requested") say(place.current, FOLLOWED_FLASH_NOTICE);
  }

  /** Every board of theirs at once. */
  async function stop() {
    if (!(await askFirst({ title: `Unfollow ${props.name}?`, body: UNFOLLOW_COPY, confirm: "Unfollow", destructive: true }))) return;
    await show({ all: false, picked: [] }, async () => {
      await unfollow.mutateAsync(props.userId);
      return true;
    });
  }

  const followAll = async () => ({ status: await follow.mutateAsync(props.userId) });

  /** All of theirs. With several here already, someone new doesn't have to wait long for the others. */
  async function read(now: Now, known: FollowableBoard[]) {
    const reading = readBoards(props.userId, props.handle).then((boards) => boards.map(asFollowable));
    if (now.isFollowing || known.length < 2) return run(() => reading);
    setBusy(true);
    try {
      return await Promise.race([reading, new Promise<FollowableBoard[]>((resolve) => setTimeout(() => resolve(known), WAIT_FOR_BOARDS_MS))]);
    } catch {
      return known;
    } finally {
      setBusy(false);
    }
  }

  /**
   * `front`: the board in front, for "only this one". `adds`: it isn't followed,
   * others of theirs are. `known`: boards that are already here, for one that
   * only a share code shows, and for when the others can't be read. `isMenu`: "Choose boards" was pressed, not the button.
   */
  async function ask(front: string | null, { adds = false, isMenu = false, known = () => [] }: { adds?: boolean; isMenu?: boolean; known?: () => FollowableBoard[] } = {}) {
    const here = [...new Map(known().map((board) => [board.id, board])).values()];
    // What the sheet starts from is what gets saved, so it waits for the list of who I follow.
    setIsReading(true);
    const before = await run(readFollowing);
    const seen = before && (await read(followedOf(before, props.userId), here));
    setIsReading(false);
    if (!before || !seen) return;
    const now = followedOf((await readFollowing().catch(() => null)) ?? before, props.userId);
    // Another account since then, in another tab of the browser: these boards aren't for it to see.
    if (!(await isStillMe().catch(() => false))) return;
    const byCode = here.filter(({ id }) => !seen.some((board) => board.id === id) && now.followed.includes(id));
    const boards = byHabit([...seen, ...byCode], ({ habit }) => habit);
    const adding = boards.filter(({ id }) => !now.followed.includes(id)).length;

    if (boards.length < 2 && !(now.isFollowing && adding > 0)) {
      if (isMenu) return say(place.current, `${props.name} has no other board to follow.`);
      if (now.isFollowing) return stop();
      const shows = notice(now);
      if (shows && !(await askFirst({ ...shows, confirm: "Follow" }))) return;
      return start(now, { all: true, picked: [] }, adding, followAll);
    }

    const answer = await askWhichBoards({ ...now, adds: adds ? front : null, boards, front, name: props.name, notice: notice(now) });
    if (answer === "unfollow") return stop();
    if (!answer) return;
    if (answer.all) return start(now, answer, adding, followAll);
    // One I follow and can't see at the moment, such as a habit that is put away, stays as it is.
    const unseen = now.followed.filter((id) => !boards.some((board) => board.id === id));
    const boardIds = [...answer.picked, ...unseen];
    return start(now, answer, answer.picked.filter((id) => !now.followed.includes(id)).length, async () => {
      const { followed, status } = await followBoards.mutateAsync({ boardIds, userId: props.userId });
      return { isShort: followed !== null && followed < boardIds.length, status };
    });
  }

  return {
    busy,
    choose: (...input: Parameters<typeof ask>) => once(() => {
        from("choose");
        return ask(...input);
      }),
    end: () =>
      once(() => {
        from("end");
        return stop();
      }),
    isReading,
    next,
    onlyThese,
  };
}

const WORD = { flexShrink: 0, minHeight: PILL_HEIGHT, justifyContent: "center", paddingHorizontal: 16 } as const;

/** One shape for both: a white "Follow" that draws together into a round icon, as large as Cheer. The place it stands in keeps its height. */
function FollowShape({ followsMe, isOn, isReading, onPress, name }: { followsMe: boolean; isOn: boolean; isReading: boolean; name: string; onPress: () => void }) {
  const reduced = useReducedMotion();
  const ms = (duration: number) => ({ duration: reduced ? 0 : duration, easing: Easing.out(Easing.cubic) });
  // The word's own size, so that larger text gets a larger button.
  const [pill, setPill] = useState<{ height: number; width: number } | null>(null);
  const turn = useSharedValue(isOn ? 1 : 0);
  const press = useSharedValue(0);
  const wait = useSharedValue(0);

  useEffect(() => {
    turn.value = withTiming(isOn ? 1 : 0, ms(SHAPE_MS));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOn, reduced]);
  // Most answers are here before anyone has to be told to wait.
  useEffect(() => {
    wait.value = isReading ? withDelay(SPINNER_AFTER_MS, withTiming(1, ms(FADE_MS))) : withTiming(0, ms(FADE_MS));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReading, reduced]);

  const shape = useAnimatedStyle(() => ({
    height: interpolate(turn.value, [0, 1], [pill?.height ?? PILL_HEIGHT, ROUND]),
    // Not measured yet: the word gives the width by itself.
    width: pill ? interpolate(turn.value, [0, 1], [pill.width, ROUND]) : turn.value === 1 ? ROUND : "auto",
    backgroundColor: interpolateColor(turn.value, [0, 1], [PILL_COLOR, ROUND_COLOR]),
    transform: [{ scale: 1 - press.value * 0.05 }],
  }));
  const word = useAnimatedStyle(() => ({ opacity: interpolate(turn.value, [0, 0.45], [1, 0], "clamp") * (1 - wait.value) }));
  const icon = useAnimatedStyle(() => ({
    opacity: interpolate(turn.value, [0.45, 1], [0, 1], "clamp") * (1 - wait.value),
    transform: [{ scale: interpolate(turn.value, [0.45, 1], [0.7, 1], "clamp") }],
  }));
  const spinner = useAnimatedStyle(() => ({ opacity: wait.value }));

  const label = (
    <Text numberOfLines={1} style={{ color: theme.colors.textInverse, fontSize: 15, fontWeight: "600", letterSpacing: -0.3 }}>
      {followsMe ? "Follow back" : "Follow"}
    </Text>
  );
  return (
    <Pressable
      accessibilityHint={isOn ? "Changes what you follow" : undefined}
      accessibilityLabel={isOn ? connectedLabel(name, followsMe) : followsMe ? `Follow ${name} back` : `Follow ${name}`}
      accessibilityRole="button"
      accessibilityState={{ busy: isReading }}
      hitSlop={4}
      onPress={onPress}
      onPressIn={() => (press.value = withTiming(1, ms(90)))}
      onPressOut={() => (press.value = withTiming(0, ms(220)))}
      style={{ minHeight: ROUND, alignItems: "flex-end", justifyContent: "center" }}
    >
      {/* Measured beside the shape: inside it, a button that starts round would leave the word only its own width. */}
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ position: "absolute", right: 0, width: 400, alignItems: "flex-end", opacity: 0 }}>
        <View
          onLayout={({ nativeEvent: { layout } }) => {
            // A browser rounds, and half a point too little cuts the word.
            const width = Math.ceil(layout.width) + 1;
            if (width !== pill?.width || layout.height !== pill.height) setPill({ height: layout.height, width });
          }}
          style={WORD}
        >
          {label}
        </View>
      </View>
      <Animated.View style={[{ flexDirection: "row", alignItems: "center", justifyContent: "center", borderRadius: ROUND / 2, borderCurve: "continuous", overflow: "hidden" }, shape]}>
        <Animated.View style={[WORD, { width: pill?.width }, word]}>{label}</Animated.View>
        <Animated.View pointerEvents="none" style={[MIDDLE, icon]}>
          <Icon color={theme.colors.textPrimary} name={followsMe ? "people" : "following"} size={19} />
        </Animated.View>
        {isReading ? (
          <Animated.View pointerEvents="none" style={[MIDDLE, spinner]}>
            <ActivityIndicator color={isOn ? theme.colors.textPrimary : theme.colors.textInverse} size="small" />
          </Animated.View>
        ) : null}
      </Animated.View>
    </Pressable>
  );
}

/** The one follow button, beside the name. It answers at the tap, and goes back if nothing came of it. */
export function FollowButton(props: Followed & {
  /** The board in front, where there is one. */
  front?: string | null;
  known?: () => FollowableBoard[];
}): ReactNode {
  const { choose, isReading, next } = useFollow(props);
  const now = useFollowed(props);
  const followsMe = useFollowsMe(props.userId);
  const front = props.front ?? null;
  const isOn = next ? next.all || followsFront(front, { followed: next.picked, isFollowing: next.picked.length > 0 }) : now.isLoaded ? followsFront(front, now) : now.isFollowing;
  return <FollowShape followsMe={followsMe} isOn={isOn} isReading={isReading} name={props.name} onPress={() => void choose(front, { adds: now.isFollowing && !isOn, known: props.known })} />;
}
