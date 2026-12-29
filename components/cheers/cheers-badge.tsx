import { useRouter, type Href } from "expo-router";
import { useEffect, useRef } from "react";
import { Text, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";

import { Avatar } from "@/components/community/community-ui";
import { Appear } from "@/components/ui/appear";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { cheerColor, cheersOnBoard, latestCheers, type ReceivedCheer } from "@/lib/cheers";
import { MOTION, timing } from "@/lib/motion";
import { failures } from "@/lib/observability";

import { CheerSymbol } from "./cheer-symbol";

/** A face in the color this friend has on my board. */
export function CheerFace({ cheer, size }: { cheer: Pick<ReceivedCheer, "avatarUrl" | "color" | "name">; size: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, borderWidth: size > 40 ? 2.5 : 2, borderColor: cheerColor(cheer.color), alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.bgBase }}>
      <Avatar name={cheer.name} size={size - (size > 40 ? 10 : 6)} url={cheer.avatarUrl} />
    </View>
  );
}

const SEEN_AFTER_MS = 1_500;

/**
 * Home: how many people cheered this board since yesterday, as likes under a picture. It looks nothing like
 * the line of friends to cheer. Nothing on a day without a cheer. `active`: it is on screen.
 */
export function CheersBadge({ active, boardId }: { active: boolean; boardId: string | null }) {
  const router = useRouter();
  const { cheers, see } = useCheers();
  const mine = cheersOnBoard(cheers.received, boardId);
  const count = latestCheers(mine).length;
  const shows = cheers.available && count > 0;
  // Seen here: no notification for these any more.
  const unseen = active && shows ? mine.filter((cheer) => !cheer.seen).map((cheer) => cheer.id).join() : "";
  useEffect(() => {
    if (!unseen) return;
    const timer = setTimeout(() => see(unseen.split(",")).catch((error) => failures.note(error, "cheers")), SEEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [see, unseen]);
  // One that wasn't seen yet pops, once it is on screen.
  const still = useReducedMotion();
  const popped = useRef("");
  const scale = useSharedValue(1);
  useEffect(() => {
    if (!unseen || unseen === popped.current) return;
    popped.current = unseen;
    if (!still) scale.value = withSequence(withTiming(1.16, timing(MOTION.pressOut)), withSpring(1, { damping: 9, stiffness: 260 }));
  }, [scale, still, unseen]);
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  if (!shows) return null;
  return (
    <Appear>
      <Press
        accessibilityHint="Shows who cheered you"
        accessibilityLabel={count === 1 ? "1 cheer" : `${count} cheers`}
        accessibilityRole="button"
        feedback="push"
        onPress={() => router.push("/cheers" as Href)}
        style={{ minHeight: 44, justifyContent: "center" }}
      >
        <Animated.View style={[{ minHeight: 34, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1, borderColor: "#FFFFFF16", backgroundColor: "#FFFFFF0B" }, pop]}>
          <CheerSymbol on size={15} />
          <Text maxFontSizeMultiplier={1.2} style={{ color: theme.colors.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{count}</Text>
        </Animated.View>
      </Press>
    </Appear>
  );
}
