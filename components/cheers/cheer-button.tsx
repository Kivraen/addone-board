import { useEffect, useRef, useState } from "react";
import { Text, type TextStyle, useWindowDimensions, View, type ViewInstance } from "react-native";
import Animated, { interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { Press } from "@/components/ui/press";
import { Shows } from "@/components/ui/shows";
import { theme } from "@/constants/theme";
import { cheersLeftFor, useCheers, useCheersLeft } from "@/hooks/use-cheers";
import { type CheerTold, tellOfCheer } from "@/hooks/use-nudge-told";
import { announce } from "@/lib/announce";
import { backAfterMs } from "@/lib/cheer-volley";
import { timesCheered } from "@/lib/cheers";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { withAlpha } from "@/lib/color";
import { MOTION, timing } from "@/lib/motion";
import { failures } from "@/lib/observability";

import { useCheerStage } from "./cheer-flight";
import { CheerSymbol } from "./cheer-symbol";

/** As the line on Home: the button stays a button at the largest text, and its word stays whole. */
const LARGEST_WORD = 1.6;

/** Both buttons for a friend, Cheer and Nudge, look the same. */
export const SURFACE = { position: "absolute", inset: 0, borderRadius: 20, borderCurve: "continuous" } as const;

/** How wide each word was, for its text size: a button drawn anew, as when it fades out for another, has its width at once. */
const widths = new Map<string, number>();

/** Two words in one place, as wide as the one that shows: the button grows with it, without a jump. */
export function Word({ after, before, on, style }: { after: string; before: string; on: boolean; style: TextStyle }) {
  const still = useReducedMotion();
  const at = useSharedValue(on ? 1 : 0);
  const { fontScale } = useWindowDimensions();
  const keyOf = (word: string) => `${fontScale} ${word}`;
  const short = useSharedValue(widths.get(keyOf(before)) ?? 0);
  const long = useSharedValue(widths.get(keyOf(after)) ?? 0);
  useEffect(() => {
    at.value = withTiming(on ? 1 : 0, timing(MOTION.move, still));
  }, [at, on, still]);
  const room = useAnimatedStyle(() => ({ width: short.value + (long.value - short.value) * at.value }));
  // One leaves before the other comes: the button is wide enough by then.
  const leaving = useAnimatedStyle(() => ({ opacity: interpolate(at.value, [0, 0.4], [1, 0], "clamp") }));
  const coming = useAnimatedStyle(() => ({ opacity: interpolate(at.value, [0.5, 1], [0, 1], "clamp") }));
  // Out of the flow, so that each word has its own width, whatever the button's is now.
  const place = { position: "absolute", left: 0, top: 0, bottom: 0, width: 240, flexDirection: "row", alignItems: "center" } as const;
  return (
    <Animated.View pointerEvents="none" style={room}>
      {/* Gives the height, also with larger text. */}
      <Text aria-hidden importantForAccessibility="no" maxFontSizeMultiplier={LARGEST_WORD} numberOfLines={1} style={[style, { width: 0, opacity: 0 }]}>C</Text>
      <Animated.View style={[place, leaving]}>
        <Text
          maxFontSizeMultiplier={LARGEST_WORD}
          numberOfLines={1}
          onLayout={(event) => {
            short.value = event.nativeEvent.layout.width;
            widths.set(keyOf(before), event.nativeEvent.layout.width);
          }}
          style={[style, { color: theme.colors.textPrimary }]}
        >
          {before}
        </Text>
      </Animated.View>
      <Animated.View style={[place, coming]}>
        <Text
          maxFontSizeMultiplier={LARGEST_WORD}
          numberOfLines={1}
          onLayout={(event) => {
            // Counting on, it grows where it stands.
            const { width } = event.nativeEvent.layout;
            widths.set(keyOf(after), width);
            long.value = on && long.value > 0 ? withTiming(width, timing(MOTION.fade, still)) : width;
          }}
          style={[style, { color: theme.colors.textSecondary }]}
        >
          {after}
        </Text>
      </Animated.View>
    </Animated.View>
  );
}

/**
 * One tap: a cheer can't be taken back, and it needs no question. As often as the server allows it for one
 * check-in (Cheers.mostADay); quick taps go out together. The five squares of its plus are five cheers: each tap uses one, and one comes back every five minutes. `icon`: only the symbol, where there is
 * no room for words. It keeps its place when there is nothing to cheer. What became of a tap, or why it does nothing, the
 * line about their board says, never a message over the page.
 */
export function CheerButton({ boardId, cheered: gave, day, habit, icon, label = "Cheer", name, onCheered, ready = true, userId }: { /** The board it is on. Without one the cheer is for the person. */ boardId?: string | null; cheered: boolean; /** The day it is about. */ day?: string; /** Said by a screen reader, where one person has more than one button. */ habit?: string; icon?: boolean; label?: string; name: string; /** Told at the tap, and again if nothing went out. */ onCheered?: (cheered: boolean) => void; /** There is something to cheer; if not, it is grey. */ ready?: boolean; userId: string }) {
  // Taken back since: the button is about what stands now, as the line under the board, and a new check-in brings the cheers back.
  const cheered = gave && ready;
  const { cheer, cheers } = useCheers();
  const stage = useCheerStage();
  const symbol = useRef<ViewInstance>(null);
  const flight = useRef(0);
  const [taps, setTaps] = useState(0);
  const times = cheered && day ? timesCheered(cheers, userId, day, boardId) : 0;
  const isOpen = ready && (!cheered || (times > 0 && Boolean(boardId) && times < cheers.mostADay));
  const { allBackAt, left } = useCheersLeft(userId, day, boardId);
  const isEmpty = left === 0;
  const isGrey = !ready;
  const whom = habit ? `${name}, ${habit}` : name;
  const notYet = `You can cheer once ${name} checks in here.`;

  function tell(told: CheerTold, spoken?: string) {
    tellOfCheer(boardId ?? userId, told);
    if (spoken) announce(spoken);
  }

  async function send() {
    // Not an error: the plus shows when it goes on. Asked anew, since a sixth tap can come before the next picture.
    if (cheersLeftFor(userId, day, boardId) < 1) return triggerNavigationHaptic();
    triggerPrimaryActionSuccessHaptic();
    setTaps((count) => count + 1);
    flight.current = stage?.launch(symbol) ?? 0;
    onCheered?.(true);
    tell("sent");
    try {
      const sent = await cheer({ boardId, day, userIds: [userId] });
      if (sent === null) return;
      if (sent === 0) {
        stage?.cancel(flight.current);
        onCheered?.(false);
        tell({ isError: true, text: "Can’t cheer now · Try again later" }, `${name} can’t be cheered right now`);
      } else announce(sent > 1 ? `You cheered ${name} ${sent} times` : `You cheered ${name}`);
    } catch (error) {
      const isMany = error instanceof Error && error.message.includes("rate_limited");
      stage?.cancel(flight.current);
      onCheered?.(false);
      failures.note(error, "cheers");
      triggerPrimaryActionFailureHaptic();
      if (isMany) tell({ isError: true, text: "Too many cheers · Try again later" }, "That’s a lot of cheers. Try again later.");
      else tell({ isError: true, text: "Cheer not sent · Check your connection" }, "The cheer could not be sent. Check your connection.");
    }
  }

  const word = { fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.25 } as const;
  return (
    <Press
      accessibilityHint={isGrey ? notYet : cheered && isOpen ? (isEmpty ? `None left. One comes back every ${backAfterMs() > 60_000 ? `${Math.round(backAfterMs() / 60_000)} minutes` : "minute"}.` : `Cheers again. ${left} left.`) : undefined}
      accessibilityLabel={cheered ? `You cheered ${whom}${times > 1 ? `, ${times} times` : ""}` : `${label}, ${whom}`}
      accessibilityRole="button"
      accessibilityState={{ disabled: cheered && !isOpen && !icon }}
      disabled={cheered && !isOpen && !icon}
      feedback={isOpen && !isEmpty ? "push" : "none"}
      hitSlop={4}
      onPress={() => (isOpen ? void send() : cheered ? tell("sent", "You cheered this today.") : tell({ isError: false, text: "Not yet today · Cheer after the check-in" }, notYet))}
      style={{
        minHeight: 40,
        minWidth: 40,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        paddingLeft: icon ? 0 : 12,
        paddingRight: icon ? 0 : 15,
      }}
    >
      <Shows off={isGrey ? 0.45 : 0} on={!cheered && !isGrey} style={[SURFACE, { backgroundColor: withAlpha(theme.colors.textPrimary, 0.1) }]} />
      <Shows on={cheered} style={[SURFACE, { borderWidth: 1, borderColor: withAlpha(theme.colors.textPrimary, 0.1) }]} />
      <Shows off={0.3} on={!isGrey}>
        <View collapsable={false} ref={symbol}>
          <CheerSymbol on={cheered} allBackAt={allBackAt} isIdle={isGrey} size={icon ? 20 : 18} taps={taps} />
        </View>
      </Shows>
      {icon ? null : (
        <Shows off={0.45} on={!isGrey && !isEmpty}>
          <Word after={times > 1 ? `Cheered ×${times}` : "Cheered"} before={label} on={cheered} style={word} />
        </Shows>
      )}
    </Press>
  );
}
