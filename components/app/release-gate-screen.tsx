import { Linking, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { theme } from "@/constants/theme";

const FALLBACK_MESSAGE =
  "An update is required to keep using AddOne. Please install the latest version from the App Store.";

type ReleaseGateScreenProps = {
  appStoreUrl: string | null;
  message: string | null;
};

export function ReleaseGateScreen({ appStoreUrl, message }: ReleaseGateScreenProps) {
  const insets = useSafeAreaInsets();

  function handleOpenStore() {
    if (!appStoreUrl) {
      return;
    }
    void Linking.openURL(appStoreUrl);
  }

  return (
    <View
      style={{
        backgroundColor: theme.colors.bgBase,
        flex: 1,
        paddingBottom: insets.bottom + 40,
        paddingHorizontal: 32,
        paddingTop: insets.top + 80,
      }}
    >
      <View style={{ alignItems: "center", flex: 1, gap: 18, justifyContent: "center" }}>
        <Text
          style={{
            color: theme.colors.textPrimary,
            fontFamily: theme.typography.title.fontFamily,
            fontSize: theme.typography.title.fontSize,
            lineHeight: theme.typography.title.lineHeight,
            textAlign: "center",
          }}
        >
          Update required
        </Text>
        <Text
          style={{
            color: theme.colors.textSecondary,
            fontFamily: theme.typography.body.fontFamily,
            fontSize: theme.typography.body.fontSize,
            lineHeight: theme.typography.body.lineHeight,
            textAlign: "center",
          }}
        >
          {message ?? FALLBACK_MESSAGE}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={!appStoreUrl}
        onPress={handleOpenStore}
        style={({ pressed }) => ({
          alignItems: "center",
          backgroundColor: appStoreUrl ? theme.colors.control : theme.colors.bgSurface,
          borderRadius: 999,
          opacity: pressed ? 0.7 : 1,
          paddingHorizontal: 32,
          paddingVertical: 16,
        })}
      >
        <Text
          style={{
            color: appStoreUrl ? theme.colors.textInverse : theme.colors.textPrimary,
            fontFamily: theme.typography.body.fontFamily,
            fontSize: theme.typography.body.fontSize,
            fontWeight: "600",
            lineHeight: theme.typography.body.lineHeight,
          }}
        >
          {appStoreUrl ? "Open the App Store" : "Update unavailable"}
        </Text>
      </Pressable>
    </View>
  );
}
