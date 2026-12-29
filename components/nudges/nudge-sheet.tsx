import { useEffect, useMemo, useState } from "react";
import { ScrollView, Text, TextInput, type TextStyle, useWindowDimensions, View } from "react-native";
import Animated, { cancelAnimation, Easing, interpolate, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";

import { Avatar } from "@/components/community/community-ui";
import { Button } from "@/components/ui/button";
import { DialogHeading } from "@/components/ui/dialog-content";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { useAnnounce } from "@/hooks/use-announce";
import { useFriends } from "@/hooks/use-friends";
import { useMyNudgeColor } from "@/hooks/use-my-color";
import { useNudges } from "@/hooks/use-nudges";
import { buildBoardCells, getMergedPalette, getTodayHighlight, isSimpleBoard } from "@/lib/board";
import { withAlpha } from "@/lib/color";
import { showSheet } from "@/lib/dialog";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { MOTION, timing } from "@/lib/motion";
import { cleanNudge, firstName, NUDGE_LINES, NUDGE_MAX, nudgeProblem, type OpenNudge, weekLine } from "@/lib/nudges";
import { failures } from "@/lib/observability";
import type { SharedBoard } from "@/types/addone";

const REFUSED = "These words can’t be sent. Write it another way.";
const DAYS = ["M", "T", "W", "T", "F", "S", "S"] as const;
/** From here on it says how much is left. */
const COUNTS_FROM = NUDGE_MAX - 20;
/** The week stands a little further in than the bubble, so that its tip is clear of the corners. */
const WEEK_INSET = 6;
/** The space beside a sheet's content. */
const SIDE = 24;
/** How long the message takes into today's light. */
const GOES_MS = 340;
const ROUND_MS = 1_800;
/** On lower screens it stands closer, or three lines push the button under the keyboard. */
const LOW = 900;
/** Words this large still break between words. */
const LARGEST = 1.5;

const QUIET = process.env.EXPO_OS === "web" ? ({ outlineStyle: "none", fieldSizing: "content" } as unknown as TextStyle) : null;

/** Today: it beats as it will on their board, answers every letter, and glows more the more is said. */
function TodayLight({ gone, kick, said }: { gone: SharedValue<number>; kick: SharedValue<number>; said: SharedValue<number> }) {
  const still = useReducedMotion();
  const color = useMyNudgeColor();
  const at = useSharedValue(0);
  useEffect(() => {
    if (still) return;
    at.value = withRepeat(withTiming(1, { duration: ROUND_MS, easing: Easing.linear }), -1);
    return () => cancelAnimation(at);
  }, [at, still]);
  const light = useAnimatedStyle(() => {
    const beat = interpolate(at.value, [0, 0.06, 0.2, 0.26, 0.33, 0.48, 1], [0, 1, 0.1, 0.1, 1, 0, 0]);
    return { transform: [{ scale: 1 + beat * 0.08 + kick.value * 0.1 + said.value * 0.05 + interpolate(gone.value, [0, 0.7, 0.85, 1], [0, 0, 0.45, 0.1]) }] };
  });
  const glow = useAnimatedStyle(() => ({
    opacity: Math.min(1, interpolate(at.value, [0, 0.06, 0.2, 0.26, 0.33, 0.48, 1], [0.35, 0.7, 0.4, 0.4, 0.7, 0.35, 0.35]) + kick.value * 0.25 + said.value * 0.3),
    transform: [{ scale: 1 + kick.value * 0.12 + said.value * 0.16 + interpolate(gone.value, [0, 0.7, 0.9, 1], [0, 0, 0.8, 0.3]) }],
  }));
  return (
    <>
      <Animated.View style={[{ position: "absolute", inset: 0, borderRadius: 9, borderCurve: "continuous", backgroundColor: color, boxShadow: `0 0 26px 5px ${color}` }, glow]} />
      <Animated.View style={[{ flex: 1, borderRadius: 9, borderCurve: "continuous", backgroundColor: color }, light]} />
    </>
  );
}

/** Their week as seven large lights would show it: what is done, today, and what is left. */
function Week({ board, gone, kick, said }: { board: SharedBoard; gone: SharedValue<number>; kick: SharedValue<number>; said: SharedValue<number> }) {
  const today = getTodayHighlight(board);
  const color = getMergedPalette(board.paletteId, board.customPalette).dayOn;
  const week = useMemo(() => buildBoardCells(board).slice(0, 7).map((row) => row[today.col] === "done"), [board, today.col]);
  return (
    <View accessibilityLabel={`${week.filter(Boolean).length} of ${board.weeklyTarget} days this week`} accessible style={{ flexDirection: "row", marginHorizontal: WEEK_INSET }}>
      {DAYS.map((day, row) => {
        const isToday = row === today.row;
        return (
          <View key={row} style={{ flex: 1, alignItems: "center", gap: 9, zIndex: isToday ? 0 : 1 }}>
            <Text maxFontSizeMultiplier={1.3} style={{ color: isToday ? theme.colors.textPrimary : theme.colors.textTertiary, fontSize: 13, lineHeight: 17, fontWeight: isToday ? "700" : "500" }}>{day}</Text>
            <View style={{ width: 34, height: 34 }}>
              {isToday ? (
                <TodayLight gone={gone} kick={kick} said={said} />
              ) : (
                <View style={{ flex: 1, borderRadius: 9, borderCurve: "continuous", backgroundColor: week[row] ? color : withAlpha(theme.colors.textPrimary, 0.07), boxShadow: week[row] ? `0 0 14px ${withAlpha(color, 0.28)}` : undefined }} />
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** The message. `onDone`: whether it went out; if not, they can't be nudged any more today. */
export function NudgeComposer({ onDone, takesFocus, to }: { onDone: (isSent: boolean) => void; takesFocus?: boolean; to: OpenNudge }) {
  const { send } = useNudges();
  const { sharedBoards } = useFriends({ live: false });
  // As it was when the sheet opened: it is sent for this day.
  const [board] = useState(() => sharedBoards.find((shared) => shared.boardId === to.boardId) ?? null);
  const still = useReducedMotion();
  const color = useMyNudgeColor();
  const [message, setMessage] = useState("");
  const [refused, setRefused] = useState("");
  const [isClosed, setIsClosed] = useState(false);
  const [failed, setFailed] = useState(false);
  /** The server doesn't know of my check-in yet. */
  const [isFirst, setIsFirst] = useState(false);
  const [sending, setSending] = useState(false);
  const [isSent, setIsSent] = useState(false);
  const [focused, setFocused] = useState(false);
  const { height, width } = useWindowDimensions();
  const isLow = height < LOW;
  const kick = useSharedValue(0);
  const said = useSharedValue(0);
  const gone = useSharedValue(0);
  const name = firstName(to.name);
  const length = [...message].length;
  const problem = nudgeProblem(message) ?? (refused && refused === cleanNudge(message) ? REFUSED : failed ? "Not sent. Check your connection." : isFirst ? "Your check-in is still on its way. Try again in a moment." : null);
  useAnnounce(problem);
  // Across the seven columns, in shares of the width.
  const row = board ? getTodayHighlight(board).row : 3;
  const at = (row + 0.5) / 7;
  const line = useMemo(() => {
    if (!board) return `${name} hasn’t done today yet.`;
    const today = getTodayHighlight(board);
    const week = buildBoardCells(board).slice(0, 7).map((cells) => cells[today.col] === "done");
    return weekLine(board.habitName, { done: week.filter(Boolean).length, goal: isSimpleBoard(board) ? 0 : board.weeklyTarget, todayRow: today.row });
  }, [board, name]);
  const beside = (0.5 - at) * 2 * WEEK_INSET;

  function write(next: string) {
    setFailed(false);
    setIsFirst(false);
    setMessage(next);
    if (still) return;
    said.value = withTiming(Math.min(1, next.length / 50), timing(MOTION.move));
    kick.value = withSequence(withTiming(1, { duration: 60 }), withTiming(0, timing(MOTION.move)));
  }

  async function submit() {
    if (isSent) return;
    setSending(true);
    setIsFirst(false);
    setFailed(false);
    try {
      const answer = await send({ message, to });
      if (answer === "words") {
        triggerPrimaryActionFailureHaptic();
        setRefused(cleanNudge(message));
        setSending(false);
        return;
      }
      if (answer === "first") {
        setIsFirst(true);
        setSending(false);
        return;
      }
      if (answer === "closed") return setIsClosed(true);
      triggerPrimaryActionSuccessHaptic();
      setIsSent(true);
      if (still) return onDone(true);
      gone.value = withTiming(1, { duration: GOES_MS + 160, easing: Easing.linear });
      setTimeout(() => onDone(true), GOES_MS + 160);
    } catch (error) {
      failures.note(error, "nudges");
      triggerPrimaryActionFailureHaptic();
      setFailed(true);
      setSending(false);
    }
  }

  // Into today's light: it shrinks towards the tip of the bubble.
  const goes = useAnimatedStyle(() => {
    const share = interpolate(gone.value, [0, 0.68], [0, 1], "clamp");
    const way = share * share;
    return { opacity: interpolate(share, [0, 0.7, 1], [1, 1, 0]), transform: [{ translateY: -40 * way }, { scaleX: 1 - 0.94 * way }, { scaleY: 1 - 0.8 * way }] };
  });
  const leaves = useAnimatedStyle(() => ({ opacity: interpolate(gone.value, [0, 0.35], [1, 0], "clamp") }));
  // These stay, so that the sheet isn't empty while it leaves.
  const waits = useAnimatedStyle(() => ({ opacity: interpolate(gone.value, [0, 0.35], [1, 0.45], "clamp") }));

  if (isClosed) {
    return (
      <View style={{ gap: 24 }}>
        <DialogHeading message="Today or the week is done meanwhile, or the day is over.">{`${name} needs no nudge now`}</DialogHeading>
        <Button label="OK" onPress={() => onDone(false)} />
      </View>
    );
  }
  const bubble = withAlpha(color, focused ? 0.24 : 0.17);
  return (
    <View style={{ gap: isLow ? 17 : 22 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 13 }}>
        <Avatar name={to.name} size={48} url={board?.ownerAvatarUrl} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <DialogHeading largest={LARGEST} takesFocus={takesFocus}>{`Nudge ${name}`}</DialogHeading>
          <Text maxFontSizeMultiplier={LARGEST} style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, letterSpacing: -0.15 }}>{line}</Text>
        </View>
      </View>

      <View style={{ gap: isLow ? 14 : 18 }}>
        {board ? <Week board={board} gone={gone} kick={kick} said={said} /> : null}
        <View style={{ gap: 8 }}>
          <Animated.View style={[{ transformOrigin: [`${at * 100}%`, 0, 0] }, goes]}>
            {board ? (
              // The tip of the bubble, under today.
              <View style={{ height: 9, overflow: "hidden" }}>
                <View style={{ position: "absolute", top: 3, left: `${at * 100}%`, width: 16, height: 16, marginLeft: beside - 8, borderTopLeftRadius: 4, backgroundColor: bubble, transform: [{ rotate: "45deg" }] }} />
              </View>
            ) : null}
            <View style={{ minHeight: 92, borderRadius: 24, borderTopLeftRadius: row === 0 ? 12 : 24, borderTopRightRadius: row === 6 ? 12 : 24, borderCurve: "continuous", backgroundColor: bubble }}>
              <TextInput
                accessibilityHint={`At most ${NUDGE_MAX} characters`}
                accessibilityLabel="Your message"
                editable={!sending}
                maxFontSizeMultiplier={LARGEST}
                maxLength={NUDGE_MAX}
                multiline
                numberOfLines={process.env.EXPO_OS === "web" ? 1 : undefined}
                onBlur={() => setFocused(false)}
                onChangeText={(next) => write(next.replace(/\n/g, " "))}
                onFocus={() => setFocused(true)}
                placeholder={`Say something to ${name}`}
                placeholderTextColor={withAlpha(theme.colors.textPrimary, 0.42)}
                selectionColor={color}
                style={[{ minHeight: 92, paddingHorizontal: 20, paddingTop: isLow ? 14 : 18, paddingBottom: isLow ? 14 : 18, color: theme.colors.textPrimary, fontFamily: theme.typography.body.fontFamily, fontSize: 21, lineHeight: 28, fontWeight: "500", letterSpacing: -0.4 }, QUIET]}
                submitBehavior="blurAndSubmit"
                value={message}
              />
            </View>
          </Animated.View>
          <Animated.View style={[{ minHeight: 18, flexDirection: "row", justifyContent: "space-between", gap: 12, paddingHorizontal: 4 }, leaves]}>
            <Text maxFontSizeMultiplier={LARGEST} style={{ flex: 1, color: problem ? theme.colors.statusErrorMuted : theme.colors.textTertiary, fontSize: 13, lineHeight: 18 }}>{problem ?? `Only ${name} sees it.`}</Text>
            {length >= COUNTS_FROM ? <Text maxFontSizeMultiplier={LARGEST} style={{ color: theme.colors.textTertiary, fontSize: 13, lineHeight: 18, fontVariant: ["tabular-nums"] }}>{`${NUDGE_MAX - length} left`}</Text> : null}
          </Animated.View>
        </View>
      </View>

      <Animated.View style={[{ gap: isLow ? 14 : 18 }, waits]}>
        <ScrollView contentContainerStyle={{ gap: 8, paddingHorizontal: SIDE }} horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -SIDE }}>
          {NUDGE_LINES.map((line) => {
            const chosen = message === line;
            return (
              <Press
                accessibilityHint="Puts it into your message"
                accessibilityLabel={line}
                accessibilityRole="button"
                accessibilityState={{ selected: chosen }}
                disabled={sending}
                feedback="push"
                key={line}
                onPress={() => {
                  triggerNavigationHaptic();
                  write(line);
                }}
                style={{ minHeight: 40, maxWidth: width - 2 * SIDE, justifyContent: "center", paddingVertical: 8, paddingHorizontal: 15, borderRadius: 20, borderCurve: "continuous", backgroundColor: withAlpha(theme.colors.textPrimary, chosen ? 0.2 : 0.08) }}
              >
                <Text maxFontSizeMultiplier={LARGEST} style={{ color: chosen ? theme.colors.textPrimary : theme.colors.textSecondary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 }}>{line}</Text>
              </Press>
            );
          })}
        </ScrollView>
        <Button disabled={!cleanNudge(message) || (Boolean(problem) && !failed && !isFirst)} label="Send nudge" loading={sending && !isSent} onPress={() => void submit()} />
      </Animated.View>
    </View>
  );
}

/** `onClosed` runs once the sheet has left, so that what follows is seen. */
export function openNudgeSheet(to: OpenNudge, onClosed: (isSent: boolean) => void) {
  let isSent = false;
  triggerNavigationHaptic();
  showSheet(
    `Nudge ${firstName(to.name)}`,
    (close) => (
      <NudgeComposer
        onDone={(sent) => {
          isSent = sent;
          close();
        }}
        to={to}
      />
    ),
    () => onClosed(isSent),
  );
}
