import { ActivityIndicator, Pressable, Text, View } from "react-native";

import { Icon, type IconName } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

export interface ButtonProps {
  label: string;
  onPress: () => void;
  /** primary: the one next step, white. secondary: everything else. destructive: red text, never a red block. */
  tone?: "primary" | "secondary" | "destructive";
  loading?: boolean;
  disabled?: boolean;
  icon?: IconName;
  compact?: boolean;
  accessibilityHint?: string;
  accessibilityLabel?: string;
}

/** The app's one button: 52 points high, or a 34-point pill beside a name. */
export function Button(props: ButtonProps) {
  const tone = props.tone ?? "primary";
  const blocked = Boolean(props.disabled || props.loading);
  const filled = tone === "primary";
  const color =
    filled && !props.disabled ? theme.colors.textInverse : tone === "destructive" ? theme.colors.statusErrorMuted : props.disabled ? theme.colors.textTertiary : theme.colors.textPrimary;
  const background =
    filled && !props.disabled ? theme.colors.control : withAlpha(tone === "destructive" ? theme.colors.statusErrorMuted : theme.colors.textPrimary, tone === "destructive" ? 0.12 : 0.09);
  return (
    <Pressable
      accessibilityHint={props.accessibilityHint}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityRole="button"
      accessibilityState={{ busy: props.loading, disabled: blocked }}
      disabled={blocked}
      hitSlop={props.compact ? 6 : undefined}
      onPress={props.onPress}
      style={({ pressed }) => ({
        minHeight: props.compact ? 34 : 52,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: props.compact ? 16 : 20,
        borderRadius: props.compact ? 17 : 16,
        borderCurve: "continuous",
        backgroundColor: background,
        // Red has no quieter shade of its own, so a red button that can't be used fades.
        opacity: tone === "destructive" && props.disabled ? 0.45 : pressed ? 0.8 : 1,
        transform: [{ scale: pressed ? 0.98 : 1 }],
      })}
    >
      {/* The label keeps its place while loading, so the button does not change width. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, opacity: props.loading ? 0 : 1 }}>
        {props.icon ? <Icon color={color} name={props.icon} size={props.compact ? 14 : 18} /> : null}
        <Text style={{ color, fontSize: props.compact ? 15 : 17, fontWeight: "600", letterSpacing: -0.3, textAlign: "center" }}>{props.label}</Text>
      </View>
      {props.loading ? <ActivityIndicator color={color} size="small" style={{ position: "absolute" }} /> : null}
    </Pressable>
  );
}
