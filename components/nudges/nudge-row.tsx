import { useRouter, type Href } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import Animated, { interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { SENT_TEXT, SentLine } from "@/components/cheers/sent-line";
import { Avatar } from "@/components/community/community-ui";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Said } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { useCommunityActions } from "@/hooks/use-community";
import { useNudges } from "@/hooks/use-nudges";
import { personRoute } from "@/lib/community/links";
import { BLOCK_COPY, classifyCommunityError, nameWithHandle, REPORT_REASONS } from "@/lib/community/rules";
import { askFirst, showMenu } from "@/lib/dialog";
import { HOLDS_A_NAME } from "@/lib/measure";
import { MOTION, timing } from "@/lib/motion";
import { isHidden, type PastNudge, type ReceivedNudge } from "@/lib/nudges";
import { say, sayProblem } from "@/lib/said";

import { NudgeSymbol } from "./nudge-symbol";

const placeOf = (nudge: ReceivedNudge) => `message ${nudge.id}`;

function useNudgeMenu() {
  const { report } = useNudges();
  const { block } = useCommunityActions();

  function askWhy(nudge: ReceivedNudge) {
    showMenu(
      "Report this message",
      REPORT_REASONS.map(({ label, value }) => ({
        label,
        onPress: () =>
          void report({ id: nudge.id, reason: value })
            .then((isSent) => (isSent ? say(placeOf(nudge), "Report sent. They aren’t told.") : sayProblem(placeOf(nudge), "You’ve sent the most reports allowed today. You can block them now.")))
            .catch((error) => sayProblem(placeOf(nudge), classifyCommunityError(error).title)),
      })),
    );
  }

  async function blockThem(nudge: ReceivedNudge) {
    if (!(await askFirst({ title: `Block ${nameWithHandle(nudge.name, nudge.handle)}?`, body: BLOCK_COPY, confirm: "Block", destructive: true }))) return;
    try {
      await block.mutateAsync({ userId: nudge.userId });
      say(placeOf(nudge), `You blocked ${nudge.name}`);
    } catch (error) {
      sayProblem(placeOf(nudge), classifyCommunityError(error).title);
    }
  }

  return (nudge: ReceivedNudge) =>
    showMenu(nudge.name, [
      { label: "Report", onPress: () => askWhy(nudge) },
      { destructive: true, label: "Block", onPress: () => void blockThem(nudge) },
    ]);
}

/** Words that come after a tap on Show. Their place is kept from the start, so that nothing moves when they come. */
function HiddenWords({ isShown, nudge, onShow }: { isShown: boolean; nudge: ReceivedNudge; onShow: () => void }) {
  const still = useReducedMotion();
  const at = useSharedValue(0);
  // With large text "Message hidden" can need more lines than the message.
  const [room, setRoom] = useState(0);
  const notice = useAnimatedStyle(() => ({ opacity: interpolate(at.value, [0, 0.4], [1, 0], "clamp") }));
  const words = useAnimatedStyle(() => ({ opacity: interpolate(at.value, [0.4, 1], [0, 1], "clamp") }));
  function show() {
    at.value = withTiming(1, timing(MOTION.move, still));
    onShow();
  }
  return (
    <View style={{ minHeight: room }}>
      <Animated.View accessibilityElementsHidden={!isShown} aria-hidden={!isShown} importantForAccessibility={isShown ? "auto" : "no-hide-descendants"} style={words}>
        <Text style={SENT_TEXT}>“{nudge.message}”</Text>
      </Animated.View>
      <Animated.View
        accessibilityElementsHidden={isShown}
        aria-hidden={isShown}
        importantForAccessibility={isShown ? "no-hide-descendants" : "auto"}
        onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
        style={[{ position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, pointerEvents: isShown ? "none" : "auto" }, notice]}
      >
        <Text style={SENT_TEXT}>Message hidden</Text>
        <Press accessibilityLabel={`Show the message from ${nudge.name}`} accessibilityRole="button" disabled={isShown} hitSlop={12} onPress={show}>
          <Text style={{ color: theme.colors.textPrimary, fontSize: 14, lineHeight: 19, fontWeight: "600", letterSpacing: -0.1 }}>Show</Text>
        </Press>
      </Animated.View>
    </View>
  );
}

/** A nudge in the list of what friends sent: who, and their words. The dots report or block. */
export function NudgeRow({ habit, nudge }: { /** Which of mine it was for, when I have several. */ habit?: string; nudge: PastNudge }) {
  const router = useRouter();
  const { nudges } = useNudges();
  const openMenu = useNudgeMenu();
  const [isShown, setIsShown] = useState(false);
  const hidden = isHidden(nudges, nudge);
  const waits = hidden && !isShown;
  const open = () => router.push(personRoute(nudge.handle!) as Href);
  const name = <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.4 }}>{nudge.name}</Text>;
  const words = (
    <SentLine habit={habit} symbol={<NudgeSymbol color={nudge.color} size={13} />}>
      {hidden ? <HiddenWords isShown={isShown} nudge={nudge} onShow={() => setIsShown(true)} /> : <Text style={SENT_TEXT}>“{nudge.message}”</Text>}
    </SentLine>
  );
  return (
    <View style={{ minHeight: 72, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 }}>
      <Press
        {...HOLDS_A_NAME}
        accessibilityHint={nudge.handle ? "Opens their page" : undefined}
        accessibilityLabel={waits ? `${nudge.name} nudged you, message hidden` : `${nudge.name} nudged you: ${nudge.message}`}
        accessibilityRole={nudge.handle ? "button" : undefined}
        // "Show" is a button of its own: a screen reader must reach it.
        accessible={!hidden}
        disabled={!nudge.handle}
        onPress={open}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 }}
      >
        <Avatar name={nudge.name} size={44} url={nudge.avatarUrl} />
        <View style={{ flex: 1, minWidth: 0 }}>
          {name}
          {words}
          <Said of={placeOf(nudge)} top={2} />
        </View>
      </Press>
      <Press accessibilityLabel={`More about the message from ${nudge.name}`} accessibilityRole="button" hitSlop={4} onPress={() => openMenu(nudge)} style={{ width: 40, height: 40, marginRight: -11, alignItems: "center", justifyContent: "center" }}>
        <Icon color={theme.colors.textSecondary} name="more" size={18} />
      </Press>
    </View>
  );
}
