import { type Href, Redirect, Stack, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";

import { AddOneLogoWordmark } from "@/components/branding/addone-logo";
import { LegalConsentRow } from "@/components/app/legal-consent-row";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { GlassCard } from "@/components/ui/glass-card";
import { ADDONE_LEGAL_LAST_UPDATED_LABEL } from "@/constants/legal";
import { getReturnPath } from "@/lib/return-path";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { withAlpha } from "@/lib/color";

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
      setError(nextError);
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
    return (
      <ScreenScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }} contentMaxWidth={theme.layout.narrowContentWidth}>
        <View style={{ alignItems: "center", gap: 16 }}>
          <ActivityIndicator color={theme.colors.textPrimary} />
          <Text
            style={{
              color: theme.colors.textSecondary,
              fontFamily: theme.typography.body.fontFamily,
              fontSize: theme.typography.body.fontSize,
              lineHeight: theme.typography.body.lineHeight,
              textAlign: "center",
            }}
          >
            Checking your current legal acceptance…
          </Text>
        </View>
      </ScreenScrollView>
    );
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
        <Animated.View entering={FadeIn.duration(260)}>
        <ScreenSection style={{ gap: 24 }}>
          <View style={{ alignItems: "center", gap: 18 }}>
            <AddOneLogoWordmark color="#FFFFFF" opacity={0.92} width={168} />
            <View style={{ alignItems: "center", gap: 8 }}>
              <Text
                style={{
                  color: theme.colors.textPrimary,
                  fontFamily: theme.typography.title.fontFamily,
                  fontSize: 26,fontWeight:"600",letterSpacing:-.7,
                  lineHeight: 30,
                  textAlign: "center",
                }}
              >
                Review the latest legal terms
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
                AddOne was updated on {ADDONE_LEGAL_LAST_UPDATED_LABEL}. Review the Terms of Use and Privacy Policy to keep using the app.
              </Text>
            </View>
          </View>

          <GlassCard style={{ gap: 18, paddingHorizontal: 18, paddingVertical: 20 }}>
            {error ? (
              <View
                style={{
                  borderRadius: theme.radius.card,
                  borderWidth: 1,
                  borderColor: withAlpha(theme.colors.statusErrorMuted, 0.22),
                  backgroundColor: withAlpha(theme.colors.statusErrorMuted, 0.12),
                  paddingHorizontal: 14,
                  paddingVertical: 14,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.statusErrorMuted,
                    fontFamily: theme.typography.body.fontFamily,
                    fontSize: theme.typography.body.fontSize,
                    lineHeight: theme.typography.body.lineHeight,
                  }}
                >
                  {error}
                </Text>
              </View>
            ) : null}

            <LegalConsentRow
              accepted={hasAcceptedLegal}
              disabled={isSubmitting}
              onOpenPrivacy={() => {
                router.push("/privacy");
              }}
              onOpenTerms={() => {
                router.push("/terms");
              }}
              onToggle={() => {
                setHasAcceptedLegal((current) => !current);
                setError(null);
              }}
              subtitle={`Updated ${ADDONE_LEGAL_LAST_UPDATED_LABEL}.`}
            />

            <Pressable
              accessibilityRole="button"
              disabled={!hasAcceptedLegal || isSubmitting}
              onPress={() => {
                void handleContinue();
              }}
              style={{
                alignItems: "center",
                justifyContent: "center",
                minHeight: 56,
                borderRadius: theme.radius.sheet,
                backgroundColor: hasAcceptedLegal && !isSubmitting ? theme.colors.textPrimary : withAlpha(theme.colors.bgElevated, 0.94),
                borderWidth: hasAcceptedLegal && !isSubmitting ? 0 : 1,
                borderColor: hasAcceptedLegal && !isSubmitting ? "transparent" : withAlpha(theme.colors.textPrimary, 0.12),
              }}
            >
              {isSubmitting ? (
                <ActivityIndicator color={theme.colors.textInverse} />
              ) : (
                <Text
                  style={{
                    color: hasAcceptedLegal ? theme.colors.textInverse : withAlpha(theme.colors.textPrimary, 0.68),
                    fontFamily: theme.typography.label.fontFamily,
                    fontSize: 17,fontWeight:"600",
                    lineHeight: 22,
                  }}
                >
                  Continue
                </Text>
              )}
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting}
              onPress={() => {
                void signOut();
              }}
              style={{
                alignItems: "center",
                justifyContent: "center",
                minHeight: 44,
              }}
            >
              <Text
                style={{
                  color: theme.colors.textSecondary,
                  fontFamily: theme.typography.label.fontFamily,
                  fontSize: 15,
                  lineHeight: 20,
                  textDecorationLine: "underline",
                  textDecorationColor: withAlpha(theme.colors.textSecondary, 0.72),
                }}
              >
                Sign out
              </Text>
            </Pressable>
          </GlassCard>
        </ScreenSection>
        </Animated.View>
      </ScreenScrollView>
    </>
  );
}
