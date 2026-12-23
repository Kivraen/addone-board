import { useEffect } from "react";
import { Pressable, StyleProp, View, ViewStyle } from "react-native";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

export type PrimaryActionState = "done" | "notDone" | "applying" | "disabled";

interface PrimaryActionButtonProps {
  accessibilityLabel?: string;
  accessibilityHint?: string;
  activeColor?: string;
  disabled?: boolean;
  state: PrimaryActionState;
  onPress?: () => void;
  size?: number;
  style?: StyleProp<ViewStyle>;
}

const stateAccessibilityLabel: Record<PrimaryActionState, string> = {
  done: "Mark today as not done",
  notDone: "Mark today as done",
  applying: "Applying",
  disabled: "Today action unavailable",
};

const stateStyle: Record<
  PrimaryActionState,
  {
    background: string;
    border: string;
    iconColor: string;
    shadow: string;
  }
> = {
  done: {
    background: withAlpha(theme.colors.bgElevated, 0.98),
    border: withAlpha(theme.colors.accentAmber, 0.2),
    iconColor: theme.colors.accentAmber,
    shadow: withAlpha(theme.colors.accentAmber, 0.34),
  },
  notDone: {
    background: withAlpha(theme.colors.bgElevated, 0.98),
    border: withAlpha(theme.colors.textPrimary, 0.12),
    iconColor: withAlpha(theme.colors.bgBase, 0.8),
    shadow: withAlpha(theme.colors.textPrimary, 0.06),
  },
  applying: {
    background: withAlpha(theme.colors.bgElevated, 0.98),
    border: withAlpha(theme.colors.accentAmber, 0.24),
    iconColor: theme.colors.accentAmber,
    shadow: "transparent",
  },
  disabled: {
    background: withAlpha(theme.colors.bgElevated, 0.92),
    border: withAlpha(theme.colors.textPrimary, 0.08),
    iconColor: withAlpha(theme.colors.bgBase, 0.74),
    shadow: "transparent",
  },
};

export function PrimaryActionButton({
  accessibilityLabel,
  accessibilityHint,
  activeColor,
  disabled = false,
  state,
  onPress,
  size = 94,
  style,
}: PrimaryActionButtonProps) {
  const pressed = useSharedValue(0);
  const pulseScale = useSharedValue(1);
  const pulseOpacity = useSharedValue(1);
  const isDisabled = disabled || state === "disabled" || state === "applying";
  const defaultConfig = stateStyle[state];
  const accent = activeColor ?? theme.colors.accentAmber;
  const config =
    state === "done"
      ? {
          ...defaultConfig,
          background: withAlpha(theme.colors.bgElevated, 0.98),
          border: withAlpha(accent, 0.26),
          iconColor: accent,
          shadow: withAlpha(accent, 0.34),
        }
      : state === "applying"
        ? {
            ...defaultConfig,
            border: withAlpha(accent, 0.24),
            iconColor: accent,
            shadow: "transparent",
          }
        : defaultConfig;

  useEffect(() => {
    if (state === "applying") {
      pulseScale.value = withRepeat(
        withSequence(withTiming(1.14, { duration: 700 }), withTiming(1, { duration: 700 })),
        -1,
        false,
        undefined,
        ReduceMotion.System,
      );
      pulseOpacity.value = withRepeat(
        withSequence(withTiming(0.42, { duration: 700 }), withTiming(1, { duration: 700 })),
        -1,
        false,
        undefined,
        ReduceMotion.System,
      );
      return;
    }

    pulseScale.value = withTiming(1, { duration: 140 });
    pulseOpacity.value = withTiming(1, { duration: 140 });
  }, [pulseOpacity, pulseScale, state]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: withTiming(pressed.value ? 0.985 : 1, { duration: theme.motion.press.duration }) }],
  }));
  const iconAnimatedStyle = useAnimatedStyle(() => ({
    opacity: pulseOpacity.value,
    transform: [{ scale: pulseScale.value }],
  }));
  const pixelSize = Math.max(8, Math.round(size * 0.11));
  const pixelRadius = Math.max(2, Math.round(pixelSize * 0.18));

  return (
    <Animated.View style={[animatedStyle, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? stateAccessibilityLabel[state]}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: isDisabled, busy: state === "applying" }}
        disabled={isDisabled}
        onPress={onPress}
        onPressIn={() => {
          if (!isDisabled) {
            pressed.value = 1;
          }
        }}
        onPressOut={() => {
          pressed.value = 0;
        }}
        style={{
          alignItems: "center",
          justifyContent: "center",
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: 1,
          borderColor: config.border,
          backgroundColor: config.background,
          boxShadow: config.shadow === "transparent" ? undefined : `0px 0px 34px ${config.shadow}`,
        }}
      >
        <Animated.View
          style={[
            iconAnimatedStyle,
            {
              width: Math.round(size * 0.22),
              height: Math.round(size * 0.22),
              alignItems: "center",
              justifyContent: "center",
            },
          ]}
        >
          <View
            style={{
              width: pixelSize,
              height: pixelSize,
              borderRadius: pixelRadius,
              backgroundColor: config.iconColor,
            }}
          />
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}
