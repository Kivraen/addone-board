import { type ReactNode, useEffect, useRef } from "react";
import { Text } from "react-native";
import Animated, { interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { Busy } from "@/components/ui/busy";
import { Icon, type IconName } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { MOTION, timing } from "@/lib/motion";

export interface ButtonProps {
  label: string;
  onPress: () => void;
  /** primary: the one next step, white. secondary: everything else. destructive: red text, never a red block. */
  tone?: "primary" | "secondary" | "destructive";
  loading?: boolean;
  disabled?: boolean;
  icon?: IconName;
  compact?: boolean;
  /** The most its words grow with the text size, where it stands in a bar that stays in sight. */
  largest?: number;
  /** Stands in place of the label for a moment: what the last press did. */
  said?: string | null;
  accessibilityHint?: string;
  accessibilityLabel?: string;
}

function ButtonText({ children, color, compact, largest }: { children: ReactNode; color: string; compact?: boolean; largest?: number }) {
  return <Text maxFontSizeMultiplier={largest} style={{ color, fontSize: compact ? 15 : 17, fontWeight: "600", letterSpacing: -0.3, textAlign: "center" }}>{children}</Text>;
}

/** The app's one button: 52 points high, or a 34-point pill beside a name. */
export function Button(props: ButtonProps) {
  const tone = props.tone ?? "primary";
  const last = useRef(props.said);
  useEffect(() => {
    if (props.said) last.current = props.said;
  });
  const reduced = useReducedMotion();
  const at = useSharedValue(props.said ? 1 : 0);
  const isSaying = Boolean(props.said);
  useEffect(() => {
    at.value = withTiming(isSaying ? 1 : 0, timing(MOTION.move, reduced));
  }, [at, isSaying, reduced]);
  const leaving = useAnimatedStyle(() => ({ opacity: interpolate(at.value, [0, 0.45], [1, 0], "clamp") }));
  const coming = useAnimatedStyle(() => ({ opacity: interpolate(at.value, [0.55, 1], [0, 1], "clamp") }));
  const blocked = Boolean(props.disabled || props.loading);
  const filled = tone === "primary";
  const color =
    filled && !props.disabled ? theme.colors.textInverse : tone === "destructive" ? theme.colors.statusErrorMuted : props.disabled ? theme.colors.textTertiary : theme.colors.textPrimary;
  const background =
    filled && !props.disabled ? theme.colors.control : withAlpha(tone === "destructive" ? theme.colors.statusErrorMuted : theme.colors.textPrimary, tone === "destructive" ? 0.12 : 0.09);
  return (
    <Press
      accessibilityHint={props.accessibilityHint}
      accessibilityLabel={props.said ?? props.accessibilityLabel ?? props.label}
      accessibilityRole="button"
      accessibilityState={{ busy: props.loading, disabled: blocked }}
      disabled={blocked}
      hitSlop={props.compact ? 6 : undefined}
      onPress={props.onPress}
      feedback="push"
      style={{
        minHeight: props.compact ? 34 : 52,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: props.compact ? 16 : 20,
        borderRadius: props.compact ? 17 : 16,
        borderCurve: "continuous",
        backgroundColor: background,
        // Red has no quieter shade of its own, so a red button that can't be used fades.
        opacity: tone === "destructive" && props.disabled ? 0.45 : 1,
      }}
    >
      <Busy busy={Boolean(props.loading)} color={color} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {props.icon ? <Icon color={color} name={props.icon} size={props.compact ? 14 : 18} /> : null}
        {props.said === undefined ? (
          <ButtonText color={color} compact={props.compact} largest={props.largest}>{props.label}</ButtonText>
        ) : (
          <Animated.View style={leaving}>
            <ButtonText color={color} compact={props.compact} largest={props.largest}>{props.label}</ButtonText>
          </Animated.View>
        )}
      </Busy>
      {props.said === undefined ? null : (
        // In the label's place, so the button keeps its size. One leaves before the other comes.
        <Animated.View pointerEvents="none" style={[{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 }, coming]}>
          <ButtonText color={color} compact={props.compact} largest={props.largest}>{props.said ?? last.current}</ButtonText>
        </Animated.View>
      )}
    </Press>
  );
}
