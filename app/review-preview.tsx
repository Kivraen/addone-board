import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";

import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { withAlpha } from "@/lib/color";

function SectionCopy({ children, tone = "secondary" }: { children: string; tone?: "primary" | "secondary" }) {
  return (
    <Text
      selectable
      style={{
        color: tone === "primary" ? theme.colors.textPrimary : theme.colors.textSecondary,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: theme.typography.body.fontSize,
        lineHeight: theme.typography.body.lineHeight,
      }}
    >
      {children}
    </Text>
  );
}

function ActionButton({
  label,
  onPress,
  secondary = false,
}: {
  label: string;
  onPress: () => void;
  secondary?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        alignItems: "center",
        justifyContent: "center",
        minHeight: 54,
        borderRadius: theme.radius.sheet,
        borderWidth: secondary ? 1 : 0,
        borderColor: secondary ? withAlpha(theme.colors.textPrimary, 0.12) : "transparent",
        backgroundColor: secondary ? withAlpha(theme.colors.bgElevated, 0.74) : theme.colors.textPrimary,
        paddingHorizontal: 18,
      }}
    >
      <Text
        style={{
          color: secondary ? theme.colors.textPrimary : theme.colors.textInverse,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: 17,fontWeight:"600",
          lineHeight: 22,
          textAlign: "center",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function BoundaryRow({ children }: { children: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 10 }}>
      <Text
        style={{
          color: theme.colors.accentAmber,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: 16,
          lineHeight: 22,
        }}
      >
        •
      </Text>
      <SectionCopy>{children}</SectionCopy>
    </View>
  );
}

export default function ReviewPreviewRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ activate?: string | string[] }>();
  const { enterReviewerPreview, exitReviewerPreview, isReviewerPreview } = useAuth();
  const didAutoEnterRef = useRef(false);

  useEffect(() => {
    const activateParam = Array.isArray(params.activate) ? params.activate[0] : params.activate;
    if (activateParam !== "1" || isReviewerPreview || didAutoEnterRef.current) {
      return;
    }

    didAutoEnterRef.current = true;
    void enterReviewerPreview().then(() => {
      router.replace("/");
    });
  }, [enterReviewerPreview, isReviewerPreview, params.activate, router]);

  async function handleEnterPreview() {
    await enterReviewerPreview();
    router.replace("/");
  }

  async function handleExitPreview() {
    await exitReviewerPreview();
    router.replace("/sign-in");
  }

  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          headerBackButtonDisplayMode: "minimal",
          headerLargeTitle: false,
          headerShadowVisible: false,
          headerStyle: { backgroundColor: theme.colors.bgBase },
          headerTintColor: theme.colors.textPrimary,
          title: "Preview",
          headerTitleStyle: {
            color: theme.colors.textPrimary,
            fontFamily: theme.typography.title.fontFamily,
            fontWeight:"600", fontSize: theme.typography.title.fontSize,
          },
        }}
      />

      <ScreenScrollView safeAreaEdges={["left", "right", "bottom"]} bottomInset={theme.layout.scrollBottom}>
        <Animated.View entering={FadeIn.duration(260)}>
        <ScreenSection style={{ gap: 16 }}>
          <View style={{ gap: 8 }}>
            <Text
              selectable
              style={{
                color: theme.colors.textPrimary,
                fontFamily: theme.typography.title.fontFamily,
                fontSize: 32,fontWeight:"600",letterSpacing:-.9,
                lineHeight: 38,
              }}
            >
              {isReviewerPreview ? "Sample board active" : "Explore a sample board"}
            </Text>
            <SectionCopy>
              This preview opens AddOne with sample data so App Review can inspect the experience without waiting for an email code or connecting physical hardware.
            </SectionCopy>
          </View>

          <GlassCard
            style={{
              gap: 14,
              paddingHorizontal: 18,
              paddingVertical: 18,
              backgroundColor: withAlpha(theme.colors.bgBase, 0.7),
            }}
          >
            <Text
              selectable
              style={{
                color: theme.colors.textPrimary,
                fontFamily: theme.typography.label.fontFamily,
                fontSize: 17,fontWeight:"600",
                lineHeight: 22,
              }}
            >
              What this preview covers
            </Text>
            <BoundaryRow>Home shows a sample AddOne board with local sample progress data.</BoundaryRow>
            <BoundaryRow>Explore People and Profile with sample accounts.</BoundaryRow>
            <BoundaryRow>Walk through setup without a physical board.</BoundaryRow>
          </GlassCard>

          <GlassCard
            style={{
              gap: 14,
              paddingHorizontal: 18,
              paddingVertical: 18,
              backgroundColor: withAlpha(theme.colors.bgBase, 0.7),
            }}
          >
            <Text
              selectable
              style={{
                color: theme.colors.textPrimary,
                fontFamily: theme.typography.label.fontFamily,
                fontSize: 17,fontWeight:"600",
                lineHeight: 22,
              }}
            >
              What this preview does not cover
            </Text>
            <BoundaryRow>It does not sign into a live account and does not require expiring OTP email access.</BoundaryRow>
            <BoundaryRow>It does not control or update a physical AddOne board.</BoundaryRow>
            <BoundaryRow>Device-specific realtime sync, Wi-Fi handoff, and hardware-triggered actions remain outside the preview path.</BoundaryRow>
          </GlassCard>

          <View style={{ gap: 12 }}>
            {isReviewerPreview ? (
              <>
                <ActionButton
                  label="Continue preview"
                  onPress={() => {
                    router.replace("/");
                  }}
                />
                <ActionButton label="Exit review preview" onPress={() => void handleExitPreview()} secondary />
              </>
            ) : (
              <>
                <ActionButton label="Start review preview" onPress={() => void handleEnterPreview()} />
                <ActionButton
                  label="Back to sign in"
                  onPress={() => {
                    router.back();
                  }}
                  secondary
                />
              </>
            )}
          </View>
        </ScreenSection>
        </Animated.View>
      </ScreenScrollView>
    </>
  );
}
