import { useEffect, useRef, useState } from "react";
import { Text, type TextStyle, View, type ViewInstance } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { Press } from "@/components/ui/press";
import { Shows } from "@/components/ui/shows";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { showToast } from "@/lib/dialog";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { withAlpha } from "@/lib/color";
import { MOTION, timing } from "@/lib/motion";
import { failures } from "@/lib/observability";

import { useCheerStage } from "./cheer-flight";
import { CheerSymbol } from "./cheer-symbol";

const SURFACE = { position: "absolute", inset: 0, borderRadius: 20, borderCurve: "continuous" } as const;

/** Two words in one place, as wide as the one that shows: the button grows with it, without a jump. */
function Word({ after, before, on, style }: { after: string; before: string; on: boolean; style: TextStyle }) {
  const still = useReducedMotion();
  const at = useSharedValue(on ? 1 : 0);
  const short = useSharedValue(0);
  const long = useSharedValue(0);
  useEffect(() => {
    at.value = withTiming(on ? 1 : 0, timing(MOTION.fade, still));
  }, [at, on, still]);
  const room = useAnimatedStyle(() => ({ width: short.value + (long.value - short.value) * at.value }));
  // Out of the flow, so that each word has its own width, whatever the button's is now.
  const place = { position: "absolute", left: 0, top: 0, width: 200, flexDirection: "row" } as const;
  return (
    <Animated.View style={room}>
      {/* Gives the height, also with larger text. */}
      <Text aria-hidden importantForAccessibility="no" numberOfLines={1} style={[style, { width: 0, opacity: 0 }]}>C</Text>
      <Shows on={!on} style={place}>
        <Text
          numberOfLines={1}
          onLayout={(event) => {
            short.value = event.nativeEvent.layout.width;
          }}
          style={[style, { color: theme.colors.textPrimary }]}
        >
          {before}
        </Text>
      </Shows>
      <Shows on={on} style={place}>
        <Text
          numberOfLines={1}
          onLayout={(event) => {
            long.value = event.nativeEvent.layout.width;
          }}
          style={[style, { color: theme.colors.textSecondary }]}
        >
          {after}
        </Text>
      </Shows>
    </Animated.View>
  );
}

/**
 * One tap, once: a cheer can't be taken back, and it needs no question. `icon`: only the symbol, where there is
 * no room for words. It keeps its place when there is nothing to cheer, and a tap says why.
 */
export function CheerButton({ boardId, cheered, day, habit, icon, label = "Cheer", name, onCheered, ready = true, userId }: { /** The board it is on. Without one the cheer is for the person. */ boardId?: string | null; cheered: boolean; /** The day it is about. */ day?: string; /** Said by a screen reader, where one person has more than one button. */ habit?: string; icon?: boolean; label?: string; name: string; /** Told at the tap, and again if nothing went out. */ onCheered?: (cheered: boolean) => void; /** There is something to cheer; if not, it is grey. */ ready?: boolean; userId: string }) {
  const { cheer } = useCheers();
  const stage = useCheerStage();
  const symbol = useRef<ViewInstance>(null);
  const [taps, setTaps] = useState(0);
  const isGrey = !ready && !cheered;
  const whom = habit ? `${name}, ${habit}` : name;
  const notYet = `You can cheer once ${name} checks in here.`;

  async function send() {
    triggerPrimaryActionSuccessHaptic();
    setTaps((count) => count + 1);
    const flight = stage?.launch(symbol) ?? 0;
    onCheered?.(true);
    try {
      if ((await cheer({ boardId, day, userIds: [userId] })) === 0) {
        stage?.cancel(flight);
        onCheered?.(false);
        showToast(`You already cheered ${name}, or that day is over`);
      }
      // Beside a word, "Cheered" says it already.
      else if (icon) showToast(`You cheered ${name}`);
    } catch (error) {
      stage?.cancel(flight);
      onCheered?.(false);
      failures.note(error, "cheers");
      triggerPrimaryActionFailureHaptic();
      showToast("The cheer could not be sent. Check your connection.", "error");
    }
  }

  const word = { fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.25 } as const;
  return (
    <Press
      accessibilityHint={isGrey ? notYet : undefined}
      accessibilityLabel={cheered ? `You cheered ${whom}` : `${label}, ${whom}`}
      accessibilityRole="button"
      accessibilityState={{ disabled: cheered && !icon }}
      disabled={cheered && !icon}
      feedback={isGrey || cheered ? "none" : "push"}
      hitSlop={4}
      onPress={() => (cheered ? showToast("You cheered this today.", "info") : isGrey ? showToast(notYet, "info") : void send())}
      style={{
        height: 40,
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
          <CheerSymbol on={cheered} size={icon ? 20 : 18} taps={taps} />
        </View>
      </Shows>
      {icon ? null : (
        <Word after="Cheered" before={label} on={cheered} style={word} />
      )}
    </Press>
  );
}
