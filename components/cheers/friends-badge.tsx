import { useRouter, type Href } from "expo-router";
import { type ReactNode, useEffect, useRef } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";

import { NudgeSymbol } from "@/components/nudges/nudge-symbol";
import { Appear } from "@/components/ui/appear";
import { Count } from "@/components/ui/count";
import { Press } from "@/components/ui/press";
import { Shows } from "@/components/ui/shows";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { useLocalDay } from "@/hooks/use-local-day";
import { useNudges } from "@/hooks/use-nudges";
import { cheersOnBoard, cheersToday } from "@/lib/cheers";
import { MOTION, timing } from "@/lib/motion";
import { nudgesOnBoard } from "@/lib/nudges";
import { failures } from "@/lib/observability";

import { CheerSymbol } from "./cheer-symbol";

const SEEN_AFTER_MS = 1_500;
const NUMBER = { color: theme.colors.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "600", fontVariant: ["tabular-nums"] } as const;

/** One symbol and how many. Without any it is gray and has no number. It pops when one more comes. */
function Part({ boardId, children, idle, n }: { boardId: string | null; children: ReactNode; idle: ReactNode; n: number }) {
  const still = useReducedMotion();
  const before = useRef({ boardId, n });
  const scale = useSharedValue(1);
  useEffect(() => {
    if (n > before.current.n && boardId === before.current.boardId && !still) scale.value = withSequence(withTiming(1.22, timing(MOTION.pressOut)), withSpring(1, { damping: 11, stiffness: 260 }));
    before.current = { boardId, n };
  }, [boardId, n, scale, still]);
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Animated.View style={pop}>
        <Shows on={n > 0}>{children}</Shows>
        <Shows on={n === 0} style={{ position: "absolute", inset: 0 }}>{idle}</Shows>
      </Animated.View>
      <Count before={7} maxFontSizeMultiplier={1.2} n={n} style={NUMBER} />
    </View>
  );
}

/**
 * Home, beside the date: who nudged and who cheered this board today, in one bubble. Each day starts at nothing. A tap
 * opens the page with all of them, which says what they are while it is empty. `active`: it is on screen.
 */
export function FriendsBadge({ active, boardId, isDone }: { active: boolean; boardId: string | null; /** Today, on this board: nudges leave with the check-in. */ isDone: boolean }) {
  const router = useRouter();
  const { cheers, isLoading: isLoadingCheers, see } = useCheers();
  const { isLoading: isLoadingNudges, nudges, refresh } = useNudges();
  const day = useLocalDay();
  // At midnight both start again at nothing. Which nudges are over, only the server knows.
  const readOn = useRef(day);
  useEffect(() => {
    if (readOn.current === day) return;
    readOn.current = day;
    if (nudges.available) void refresh();
  }, [day, nudges.available, refresh]);
  const mine = cheers.available ? cheersOnBoard(cheers.received, boardId) : [];
  const cheered = cheersToday(mine).length;
  const waiting = nudges.available && !isDone ? nudgesOnBoard(nudges, boardId) : [];
  // Its color stays while it gives way to the gray one.
  const nudgeColor = useRef(waiting[0]?.color);
  if (waiting[0]) nudgeColor.current = waiting[0].color;
  // Seen here: no notification for these any more.
  const unseen = active ? mine.filter((cheer) => !cheer.seen).map((cheer) => cheer.id).join() : "";
  useEffect(() => {
    if (!unseen) return;
    const timer = setTimeout(() => see(unseen.split(",")).catch((error) => failures.note(error, "cheers")), SEEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [see, unseen]);
  // Both at once: the bubble doesn't come in two pieces.
  if (isLoadingCheers || isLoadingNudges || !(cheers.available || nudges.available)) return null;
  const said = [
    waiting.length === 1 ? "1 nudge" : waiting.length > 1 ? `${waiting.length} nudges` : "",
    cheered === 1 ? "1 cheer" : cheered > 1 ? `${cheered} cheers` : "",
  ].filter(Boolean);
  return (
    <Appear>
      <Press
        accessibilityHint="Shows what friends sent you"
        accessibilityLabel={said.length ? `${said.join(", ")} today` : "From friends, nothing new today"}
        accessibilityRole="button"
        feedback="push"
        onPress={() => router.push("/cheers" as Href)}
        style={{ minHeight: 44, justifyContent: "center" }}
      >
        <View style={{ minHeight: 34, flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1, borderColor: "#FFFFFF16", backgroundColor: "#FFFFFF0B" }}>
          {nudges.available ? (
            <Part boardId={boardId} idle={<NudgeSymbol isOff size={15} />} n={waiting.length}>
              <NudgeSymbol color={nudgeColor.current} size={15} />
            </Part>
          ) : null}
          {cheers.available ? (
            <Part boardId={boardId} idle={<View style={{ opacity: 0.6 }}><CheerSymbol isIdle on size={15} /></View>} n={cheered}>
              <CheerSymbol on size={15} />
            </Part>
          ) : null}
        </View>
      </Press>
    </Appear>
  );
}
