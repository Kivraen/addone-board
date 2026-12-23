import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { theme } from "@/constants/theme";

export function StudioBack({
  onPress,
  label = "Back",
  disabled,
}: {
  onPress: () => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityRole="button"
      style={({ pressed }) => ({
        opacity: disabled ? 0.45 : 1,
        width: 44,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 14,
        borderCurve: "continuous",
        borderWidth: 1,
        backgroundColor: pressed ? theme.colors.bgStrong : theme.colors.bgElevated,
        borderColor: theme.colors.borderStrong,
      })}
    >
      <Ionicons name="chevron-back" size={22} color={theme.colors.textPrimary} />
    </Pressable>
  );
}

export function StudioAction({
  label,
  onPress,
  disabled,
  busy,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
}) {
  const blocked = !!(busy || disabled);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ busy, disabled: blocked }}
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 44,
        minWidth: 84,
        paddingHorizontal: 18,
        borderRadius: 14,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: blocked ? theme.colors.bgElevated : theme.colors.control,
        opacity: pressed ? 0.78 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator color={theme.colors.textPrimary} />
      ) : (
        <Text
          style={{
            fontSize: 16,
            fontWeight: "600",
            letterSpacing: -0.25,
            color: blocked ? theme.colors.textSecondary : theme.colors.textInverse,
          }}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

export function StudioTitle({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <Text
        accessibilityRole="header"
        style={{
          color: theme.colors.textPrimary,
          fontSize: 37,
          fontWeight: "600",
          letterSpacing: -1.35,
          flexShrink: 1,
        }}
      >
        {title}
      </Text>
      {action}
    </View>
  );
}

export function StudioHeader({ left, title, action }: { left: ReactNode; title: string; action?: ReactNode }) {
  return (
    <View style={{ gap: 15 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 }}>
        {left}
        {action}
      </View>
      <StudioTitle title={title} />
    </View>
  );
}
