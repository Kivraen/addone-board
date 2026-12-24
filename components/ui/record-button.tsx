import Ionicons from "@expo/vector-icons/Ionicons";
import { LinearGradient } from "expo-linear-gradient";
import { ActivityIndicator, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useAccent } from "@/hooks/use-accent";
import { accentTint } from "@/lib/accent";
import type { PrimaryActionState } from "./primary-action-button";

export function RecordButton({
  state,
  locked,
  reached,
  onPress,
}: {
  state: PrimaryActionState;
  locked: boolean;
  reached: boolean;
  onPress: () => void;
}) {
  const narrow = useWindowDimensions().width < 350;
  const accent = useAccent();
  const busy = state === "applying";
  const disabled = locked || state === "disabled" || busy;
  const done = state === "done";
  const label = busy ? "Waiting for board…" : disabled ? "Check-in unavailable" : "Check in";
  if (done)
    return (
      <View
        style={{
          minHeight: 64,
          paddingLeft: 18,
          paddingRight: 12,
          paddingVertical: 9,
          borderRadius: 22,
          flexDirection: "row",
          alignItems: "center",
          gap: narrow ? 8 : 12,
          backgroundColor: accentTint(accent, 0.07),
          borderWidth: 1,
          borderColor: accentTint(accent, 0.2),
        }}
      >
        <Ionicons name="checkmark" size={24} color={accent} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: "white", fontSize: 17, fontWeight: "600" }}>Checked in</Text>
          <Text style={{ color: accent, fontSize: 14 }}>
            {reached ? "Weekly goal reached" : "Recorded for today"}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Undo check-in"
          disabled={disabled}
          onPress={onPress}
          style={({ pressed }) => ({
            paddingHorizontal: narrow ? 12 : 17,
            minHeight: 44,
            justifyContent: "center",
            borderRadius: 24,
            borderWidth: 1,
            borderColor: accentTint(accent, 0.38),
            opacity: disabled || pressed ? 0.5 : 1,
          })}
        >
          <Text style={{ color: "white", fontSize: 16, fontWeight: "500" }}>Undo</Text>
        </Pressable>
      </View>
    );
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled, busy }}
      style={({ pressed }) => ({
        backgroundColor: disabled ? "#28292B" : "#A9AAA9",
        paddingBottom: pressed ? 0 : 2,
        marginTop: pressed ? 2 : 0,
        borderRadius: 22,
        borderCurve: "continuous",
        transform: [{ scale: pressed ? 0.988 : 1 }],
      })}
    >
      <LinearGradient
        colors={disabled ? ["#272A2D", "#1B1E20"] : ["#FFFFFF", "#F0F1EF"]}
        style={{
          minHeight: 62,
          paddingVertical: 9,
          borderRadius: 22,
          borderCurve: "continuous",
          flexDirection: "row",
          gap: 10,
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        {busy && <ActivityIndicator color="#F4F4F4" />}
        <Text
          style={{
            fontSize: disabled ? 17 : 19,
            letterSpacing: -0.35,
            fontWeight: "600",
            color: disabled ? "#C8C9CA" : "#151616",
          }}
        >
          {label}
        </Text>
      </LinearGradient>
    </Pressable>
  );
}
