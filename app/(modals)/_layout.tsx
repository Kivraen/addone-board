import { Redirect, Stack } from "expo-router";

import { BootScreen } from "@/components/app/boot-screen";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";

export default function ModalLayout() {
  const { legalAcceptanceStatus, mode, status } = useAuth();

  if (mode === "cloud" && (status === "loading" || (status === "signedIn" && legalAcceptanceStatus === "checking"))) {
    return <BootScreen />;
  }

  if (mode === "cloud" && status !== "signedIn" && status !== "loading") {
    return <Redirect href="/sign-in" />;
  }

  if (mode === "cloud" && status === "signedIn" && legalAcceptanceStatus === "required") {
    return <Redirect href="/legal-consent" />;
  }

  return <Stack screenOptions={{ contentStyle: { backgroundColor: theme.colors.bgBase }, headerShown: false }} />;
}
