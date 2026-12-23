import { Stack, useRouter } from "expo-router";
import { Text, View } from "react-native";

import { StudioAction } from "@/components/app/studio-controls";
import { ScreenView } from "@/components/layout/screen-frame";
import { theme } from "@/constants/theme";

export default function NotFoundScreen() {
  const router = useRouter();
  return (
    <ScreenView contentMaxWidth={theme.layout.narrowContentWidth}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ alignItems: "center", flex: 1, gap: 18, justifyContent: "center" }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 28, fontWeight: "600" }}>
          Page not found
        </Text>
        <Text style={{ color: theme.colors.textSecondary, fontSize: 16, lineHeight: 23, textAlign: "center" }}>
          This link does not lead anywhere in AddOne.
        </Text>
        <StudioAction label="Go to Home" onPress={() => router.replace("/")} />
      </View>
    </ScreenView>
  );
}
