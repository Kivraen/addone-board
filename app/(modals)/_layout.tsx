import { Redirect, Stack } from "expo-router";
import { Text, View } from "react-native";

import { ScreenFrame } from "@/components/layout/screen-frame";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";

export default function ModalLayout() {
  const { legalAcceptanceStatus, mode, status } = useAuth();

  if (mode === "cloud" && (status === "loading" || (status === "signedIn" && legalAcceptanceStatus === "checking"))) {
    return (
      <ScreenFrame>
        <View style={{ flex: 1, justifyContent: "center" }}>
          <Text
            style={{
              color: theme.colors.textSecondary,
              fontFamily: theme.typography.body.fontFamily,
              fontSize: theme.typography.body.fontSize,
              lineHeight: theme.typography.body.lineHeight,
              textAlign: "center",
            }}
          >
            Restoring your AddOne session…
          </Text>
        </View>
      </ScreenFrame>
    );
  }

  if (mode === "cloud" && status !== "signedIn" && status !== "loading") {
    return <Redirect href="/sign-in" />;
  }

  if (mode === "cloud" && status === "signedIn" && legalAcceptanceStatus === "required") {
    return <Redirect href="/legal-consent" />;
  }

  return <Stack screenOptions={{ contentStyle: { backgroundColor: theme.colors.bgBase }, headerShown: false }} />;
}
