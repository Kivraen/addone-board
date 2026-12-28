import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useAccent } from "@/hooks/use-accent";
import { withAlpha } from "@/lib/color";
import { UPDATE_STEPS } from "@/lib/firmware-update-view";

const TRACK = withAlpha(theme.colors.textPrimary, 0.12);
const SWEEP_MS = 1_500;

/** The step that runs now: a light moves through it, because nobody knows how far it is. */
function RunningSegment({ color }: { color: string }) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const at = useSharedValue(0);
  useEffect(() => {
    at.value = 0;
    if (!reduced) at.value = withRepeat(withTiming(1, { duration: SWEEP_MS, easing: Easing.inOut(Easing.quad) }), -1);
  }, [at, reduced]);
  const light = useAnimatedStyle(() => ({ transform: [{ translateX: -width * 0.6 + at.value * width * 1.6 }] }));
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ flex: 1, overflow: "hidden", borderRadius: 4, backgroundColor: withAlpha(color, reduced ? 0.55 : 0.28) }}>
      {reduced ? null : <Animated.View style={[{ width: "60%", height: "100%", borderRadius: 4, backgroundColor: color }, light]} />}
    </View>
  );
}

/** The steps of an update as one bar and a list. `failed`: it stopped at `step`. `paused`: nothing moves there now. */
export function UpdateSteps({ failed = false, paused = false, step }: { failed?: boolean; paused?: boolean; step: number }) {
  const accent = useAccent();
  return (
    <View style={{ gap: 20 }}>
      <View
        accessibilityLabel={step >= UPDATE_STEPS.length ? "All steps done" : `${failed ? "Stopped at step" : paused ? "Waiting at step" : "Step"} ${step + 1} of ${UPDATE_STEPS.length}, ${UPDATE_STEPS[step]}`}
        accessibilityLiveRegion="polite"
        accessibilityRole="progressbar"
        accessible
        style={{ flexDirection: "row", gap: 5, height: 8 }}
      >
        {UPDATE_STEPS.map((name, index) =>
          index === step && !failed && !paused ? (
            <RunningSegment color={accent} key={name} />
          ) : (
            <View key={name} style={{ flex: 1, borderRadius: 4, backgroundColor: index < step ? accent : index === step ? (failed ? theme.colors.statusErrorMuted : withAlpha(accent, 0.45)) : TRACK }} />
          ),
        )}
      </View>
      <View style={{ gap: 12 }}>
        {UPDATE_STEPS.map((name, index) => {
          const isNow = index === step;
          return (
            <View key={name} style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 22 }}>
              <View style={{ width: 20, alignItems: "center" }}>
                {index < step ? (
                  <Icon color={accent} name="check" size={14} weight="semibold" />
                ) : isNow && failed ? (
                  <Icon color={theme.colors.statusErrorMuted} name="close" size={14} weight="semibold" />
                ) : isNow && paused ? (
                  <Icon color={theme.colors.textPrimary} name="offline" size={14} weight="semibold" />
                ) : isNow ? (
                  <ActivityIndicator color={theme.colors.textPrimary} size="small" style={{ transform: [{ scale: 0.8 }] }} />
                ) : (
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: withAlpha(theme.colors.textPrimary, 0.28) }} />
                )}
              </View>
              <Text style={{ flex: 1, color: isNow ? theme.colors.textPrimary : index < step ? theme.colors.textSecondary : theme.colors.textTertiary, fontSize: 16, lineHeight: 22, fontWeight: isNow ? "600" : "400", letterSpacing: -0.25 }}>
                {name}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function Version({ label, strong, version }: { label: string; strong: boolean; version: string }) {
  return (
    <View style={{ gap: 2, flexShrink: 1 }}>
      <Text style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 19, letterSpacing: -0.05 }}>{label}</Text>
      <Text selectable style={{ color: strong ? theme.colors.textPrimary : theme.colors.textSecondary, fontSize: 28, lineHeight: 34, fontWeight: "600", fontVariant: ["tabular-nums"], letterSpacing: -0.8 }}>
        {version}
      </Text>
    </View>
  );
}

/** What is on the board, and beside it what is new. */
export function VersionPair({ installed, next }: { installed: string; next: string | null }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", flexWrap: "wrap", gap: 18 }}>
      <Version label="On the board" strong={!next} version={installed} />
      {next ? (
        <>
          <View style={{ height: 34, justifyContent: "center" }}>
            <Icon color={theme.colors.textTertiary} name="chevron" size={16} weight="semibold" />
          </View>
          <Version label="New" strong version={next} />
        </>
      ) : null}
    </View>
  );
}
