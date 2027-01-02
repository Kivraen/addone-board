import { type Href, Redirect, Stack, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Text, View } from "react-native";

import { BootScreen } from "@/components/app/boot-screen";
import { LegalConsentRow } from "@/components/app/legal-consent-row";
import { AddOneLogoWordmark } from "@/components/branding/addone-logo";
import { Notice } from "@/components/community/community-ui";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import { Button } from "@/components/ui/button";
import { ADDONE_LEGAL_LAST_UPDATED_LABEL } from "@/constants/legal";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { plainAuthError } from "@/lib/device-command-messages";
import { getReturnPath } from "@/lib/return-path";

export default function LegalConsentScreen() {
  const router = useRouter();
  const { acceptCurrentLegalDocuments, legalAcceptanceStatus, mode, signOut, status } = useAuth();
  const [hasAcceptedLegal, setHasAcceptedLegal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const returnPathRef = useRef<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleContinue() {
    if (!hasAcceptedLegal || isSubmitting) {
      return;
    }

    setError(null);
    setIsSubmitting(true);

    const nextError = await acceptCurrentLegalDocuments("reaccept_after_update");
    if (nextError) {
      setError(plainAuthError(nextError, "That didn’t work. Try again in a minute."));
      setIsSubmitting(false);
      return;
    }

    setIsSubmitting(false);
    router.replace(getReturnPath() as Href);
  }

  if (mode === "demo") {
    return <Redirect href="/" />;
  }

  if (status !== "signedIn") {
    return <Redirect href="/sign-in" />;
  }

  if (legalAcceptanceStatus === "checking") {
    return <BootScreen />;
  }

  if (legalAcceptanceStatus === "accepted" && !isSubmitting) {
    returnPathRef.current ??= getReturnPath();
    return <Redirect href={returnPathRef.current as Href} />;
  }

  return (
    <>
      <Stack.Screen
        options={{
          headerShown: false,
        }}
      />

      {/*
        safeAreaEdges skips "top" so the react-native-safe-area-context
        inset (which returns 0 on the first render after navigation and
        then snaps to the real value ~47pt) doesn't cause a "jumps down"
        flash when the user is redirected here from (app)/_layout. Same
        pattern sign-in.tsx uses. `contentInsetAdjustmentBehavior: never`
        keeps iOS from re-layering our scroll view with additional insets.
      */}
      <ScreenScrollView
        contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
        contentInsetAdjustmentBehavior="never"
        contentMaxWidth={theme.layout.narrowContentWidth}
        safeAreaEdges={["bottom", "left", "right"]}
      >
        <View style={{ gap: 32 }}>
          <View style={{ alignItems: "center", gap: 36 }}>
            <AddOneLogoWordmark color="#FFFFFF" opacity={0.92} width={150} />
            <View style={{ alignItems: "center", gap: 10 }}>
              <Text accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 28, lineHeight: 34, fontWeight: "600", letterSpacing: -0.9, textAlign: "center" }}>
                Accept the terms
              </Text>
              <Text style={{ color: theme.colors.textSecondary, fontSize: 16, lineHeight: 23, letterSpacing: -0.2, textAlign: "center" }}>
                Please read and accept them to use AddOne. They say that you build and use it at your own risk. Updated {ADDONE_LEGAL_LAST_UPDATED_LABEL}.
              </Text>
            </View>
          </View>
          {error ? <Notice text={error} tone="error" /> : null}
          <LegalConsentRow
            accepted={hasAcceptedLegal}
            disabled={isSubmitting}
            onOpenPrivacy={() => router.push("/privacy")}
            onOpenTerms={() => router.push("/terms")}
            onToggle={() => {
              setHasAcceptedLegal((current) => !current);
              setError(null);
            }}
          />
          <View style={{ gap: 10 }}>
            <Button disabled={!hasAcceptedLegal} label="Continue" loading={isSubmitting} onPress={() => void handleContinue()} />
            <Button disabled={isSubmitting} label="Sign out" onPress={() => void signOut()} tone="secondary" />
          </View>
        </View>
      </ScreenScrollView>
    </>
  );
}
