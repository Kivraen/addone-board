import { useEffect } from "react";
import { AccessibilityInfo, Text, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { clearToast, useDialogStore } from "@/lib/dialog";

const SHORT_MS = 2_400;
const PER_LETTER_MS = 45;

export function ToastHost() {
  const { top } = useSafeAreaInsets();
  const toast = useDialogStore((state) => state.toast);
  useEffect(() => {
    if (!toast) return;
    AccessibilityInfo.announceForAccessibility(toast.text);
    const timer = setTimeout(() => clearToast(toast.id), Math.max(SHORT_MS, toast.text.length * PER_LETTER_MS + 1_200));
    return () => clearTimeout(timer);
  }, [toast]);
  if (!toast) return null;
  const error = toast.tone === "error";
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: top + 10, left: 20, right: 20, alignItems: "center", zIndex: 10 }}>
      <Animated.View
        accessibilityLiveRegion="polite"
        entering={FadeInUp.duration(220)}
        exiting={FadeOutUp.duration(180)}
        key={toast.id}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 9,
          maxWidth: 420,
          borderRadius: 22,
          borderCurve: "continuous",
          borderWidth: 1,
          borderColor: theme.colors.borderStrong,
          backgroundColor: theme.colors.bgStrong,
          boxShadow: "0px 12px 32px rgba(0,0,0,0.45)",
          paddingLeft: 13,
          paddingRight: 18,
          paddingVertical: 11,
        }}
      >
        <Icon color={error ? theme.colors.statusErrorMuted : theme.colors.accent} name={error ? "alert" : toast.tone === "info" ? "info" : "checkCircle"} size={18} />
        <Text style={{ flexShrink: 1, color: theme.colors.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 }}>{toast.text}</Text>
      </Animated.View>
    </View>
  );
}
