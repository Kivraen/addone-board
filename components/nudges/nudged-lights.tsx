import { useIsFocused } from "expo-router/react-navigation";
import { useContext, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import Animated, { cancelAnimation, Easing, type SharedValue, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withSequence, withTiming } from "react-native-reanimated";

import { useMyNudgeColor } from "@/hooks/use-my-color";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightCentre } from "@/lib/board-photo";
import { MOTION, timing } from "@/lib/motion";
import { NUDGE_RISE, nudgeBeatMs, nudgePulse, stoppedColor } from "@/lib/nudge-picture";
import type { BoardLight } from "@/lib/nudges";

import { NUDGE_LANDS, pushesPast, SlideContext } from "./nudge-slide";

const LIGHT = 29;
/** The board stands still for this long first; by then a nudge just sent has left the button. */
const REST_MS = 1_100;
/** How bright mine is while it isn't on the real board. */
const DIM = 0.4;
/** From the glow it lands with. */
const SETTLES_MS = 3_600;
/** It pulses on without a seam for this many beats, days. */
const FOREVER = 100_000;
const share = (value: number, of: number) => `${(value / of) * 100}%` as const;

type Cell = { col: number; row: number };

const placeOf = ({ col, row }: Cell) => {
  const { x, y } = lightCentre(row, col);
  return { position: "absolute", left: share(x - LIGHT / 2, BOARD_PHOTO_WIDTH), top: share(y - LIGHT / 2, BOARD_PHOTO_HEIGHT), width: share(LIGHT, BOARD_PHOTO_WIDTH), aspectRatio: 1, borderRadius: "20%" } as const;
};

const NONE: BoardLight = { colors: [], is: "stopped" };

interface Shown {
  /** In beats. */
  at: SharedValue<number>;
  /** 1 as on the real board. */
  bright: SharedValue<number>;
  /** Milliseconds since mine got there; below 0 while it is on its way. */
  landed: SharedValue<number>;
  /** Whose light shines in which beat; it changes together with `at`. */
  turns: SharedValue<string[]>;
  /** 1 once a press stopped it. */
  stopped: SharedValue<number>;
}

/** The light in one friend's color: it has its turn in every round of pulses. */
function FriendLight({ cell, color, isFirst, shown, still }: { cell: Cell; color: string; isFirst: boolean; shown: Shown; still: boolean }) {
  const { at, bright, landed, stopped, turns } = shown;
  const { col } = cell;
  const style = useAnimatedStyle(() => {
    const isIn = still ? isFirst : turns.value[Math.floor(at.value) % turns.value.length] === color;
    // While mine is on its way, the others' lights make room for it.
    const room = still || landed.value >= 0 ? 1 : interpolate(landed.value, [-NUDGE_LANDS, 250 - NUDGE_LANDS], [1, 0], "clamp");
    return {
      opacity: isIn ? (still ? 0.8 : nudgePulse(at.value % 1)) * bright.value * room * (1 - stopped.value) : 0,
      transform: [{ translateX: `${pushesPast(landed.value, col) * 100}%` }],
    };
  });
  return <Animated.View style={[placeOf(cell), { backgroundColor: color, boxShadow: `0 0 12px 1px ${color}` }, style]} />;
}

/** Where my light was, once a press stopped it: still my color, very dim, as in the button. */
function StoppedLight({ cell, color, stopped }: { cell: Cell; color: string; stopped: SharedValue<number> }) {
  const style = useAnimatedStyle(() => ({ opacity: stopped.value }));
  return <Animated.View style={[placeOf(cell), { backgroundColor: stoppedColor(color) }, style]} />;
}

/**
 * Today's light on the picture of a friend's board: it pulses as on the real one, in the colors of whoever nudged it,
 * faster with each friend more. Mine is dimmed until it is there. From one to the next the same light goes on: it lands
 * bright and calms down, brightens once the real board blinks, goes over into its trace when a press stops it, and
 * gives way to the day itself (`light` null) when that is done.
 */
function Lights({ cell, isFront, light: now }: { cell: Cell; isFront: boolean; light: BoardLight | null }) {
  const still = useReducedMotion();
  const isFocused = useIsFocused();
  const mine = useMyNudgeColor();
  const slide = useContext(SlideContext);
  // What was there last goes out softly.
  const [last, setLast] = useState(now);
  if (now && (now.is !== last?.is || now.colors.join() !== last.colors.join())) setLast(now);
  const light = now ?? last ?? NONE;
  const leaves = now === null;
  const [friends, setFriends] = useState(light.is === "stopped" ? [] : light.colors);
  if (light.is !== "stopped" && light.colors.join() !== friends.join()) setFriends(light.colors);
  const isDim = light.is === "waits";
  const isStopped = light.is === "stopped";
  const at = useSharedValue(0);
  const bright = useSharedValue(isDim ? DIM : 1);
  const landed = useSharedValue(1_000);
  const stopped = useSharedValue(isStopped ? 1 : 0);
  const turns = useSharedValue(friends);
  const count = friends.length;
  const isComing = !!slide?.cell;
  // Someone who leaves the page for a moment while it slides still finds one movement.
  const plays = count > 0 && (isFocused || (isFront && isComing)) && !still && !leaves;
  const there = useSharedValue(1);
  /** The slide that landed last, here or on the board in front, and whose lights pulse now. */
  const landing = useRef(isFront ? 0 : (slide?.id ?? 0));
  const pulsing = useRef<string[] | null>(null);
  const names = friends.join();
  const turn = Math.max(0, friends.indexOf(mine));

  useEffect(() => {
    if (!plays) {
      pulsing.current = null;
      // Fading, it stays as it is.
      if (leaves) return;
      at.value = 0;
      landed.value = 1_000;
      return;
    }
    const before = pulsing.current;
    pulsing.current = friends;
    const beat = nudgeBeatMs(count);
    const on = (from: number) => withTiming(from + FOREVER, { duration: FOREVER * beat, easing: Easing.linear });
    const isNew = isComing && slide.id !== landing.current;
    if (isNew) landing.current = slide.id;
    turns.value = friends;
    if (isNew && isFront) {
      // It lands in the brightest moment of my turn; until then the others go on.
      const from = turn + NUDGE_RISE;
      const mineOn = withSequence(withTiming(from, { duration: 0 }), on(from));
      if (before) at.value = withSequence(withTiming(at.value + NUDGE_LANDS / nudgeBeatMs(before.length), { duration: NUDGE_LANDS, easing: Easing.linear }), mineOn);
      else {
        at.value = 0;
        at.value = withDelay(NUDGE_LANDS, mineOn);
      }
      landed.value = -NUDGE_LANDS;
      landed.value = withTiming(1_000, { duration: NUDGE_LANDS + 1_000, easing: Easing.linear });
      bright.value = 1;
      if (isDim) bright.value = withDelay(NUDGE_LANDS, withTiming(DIM, { duration: SETTLES_MS, easing: Easing.out(Easing.quad) }));
    } else if (before && landed.value < 0) {
      // Still on its way, and another friend's came along: it lands as before, at the new pace.
      const from = turn + NUDGE_RISE;
      at.value = 0;
      at.value = withDelay(-landed.value, withSequence(withTiming(from, { duration: 0 }), on(from)));
    } else if (before) {
      // One more or one less: the light that shines now goes on, only faster or slower.
      const from = Math.max(0, friends.indexOf(before[Math.floor(at.value) % before.length])) + (at.value % 1);
      at.value = from;
      at.value = on(from);
    } else {
      at.value = 0;
      at.value = withDelay(REST_MS, on(0));
    }
    // Once for each that slides in; its end changes nothing here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, bright, landed, leaves, names, plays, slide?.id, turns]);
  useEffect(
    () => () => {
      cancelAnimation(at);
      cancelAnimation(landed);
    },
    [at, landed],
  );

  useEffect(() => {
    if (!isComing || !isDim) bright.value = withTiming(isDim ? DIM : 1, timing(MOTION.arrive * 2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bright, isDim]);
  useEffect(() => {
    stopped.value = withTiming(isStopped ? 1 : 0, timing(MOTION.arrive * 2));
  }, [isStopped, stopped]);

  useEffect(() => {
    there.value = withTiming(leaves ? 0 : 1, timing(leaves ? MOTION.arrive : 0));
  }, [leaves, there]);
  const whole = useAnimatedStyle(() => ({ opacity: there.value }));

  return (
    <Animated.View aria-hidden pointerEvents="none" style={[{ position: "absolute", top: 0, left: 0, width: "100%", aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }, whole]}>
      {[...new Set(friends)].map((color, index) => (
        <FriendLight cell={cell} color={color} isFirst={index === 0} key={color} shown={{ at, bright, landed, stopped, turns }} still={still} />
      ))}
      {isStopped && light.colors.length ? <StoppedLight cell={cell} color={light.colors[0]} stopped={stopped} /> : null}
    </Animated.View>
  );
}

/** What nudges do on the picture of a friend's board. `isFront`: a nudge that slides goes to this one. */
export function NudgeOnBoard({ cell, isFront = true, light }: { cell: Cell | null | undefined; isFront?: boolean; light: BoardLight | null | undefined }) {
  const [had, setHad] = useState(false);
  if (light && !had) setHad(true);
  return cell && (light || had) ? <Lights cell={cell} isFront={isFront} light={light ?? null} /> : null;
}
