import { StudioTitle } from "@/components/app/studio-controls";
import { BootScreen } from "@/components/app/boot-screen";
import { HeaderBackButton } from "@/components/app/header-back-button";
import { Redirect } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Switch, Text, View } from "react-native";

import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useEmailPreferences } from "@/hooks/use-email-preferences";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { withAlpha } from "@/lib/color";
import { EmailPreferencesUpdate } from "@/types/addone";

// Browsers colour the "on" thumb teal unless told otherwise; react-native has no such prop.
const WEB_THUMB = process.env.EXPO_OS === "web" ? { activeThumbColor: theme.colors.textPrimary } : null;

function buildDefaultDraft(): EmailPreferencesUpdate {
  return {
    allNonServiceEmailEnabled: true,
    boardProgressEnabled: true,
    habitCoachingEnabled: true,
    productNewsEnabled: true,
  };
}

function PreferenceRow(props: {
  description: string;
  disabled?: boolean;
  onValueChange: (value: boolean) => void;
  title: string;
  value: boolean;
}) {
  return (
    <View
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: 14,
        justifyContent: "space-between",
        minHeight: 64,
        paddingVertical: 10,
      }}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text
          selectable
          style={{
            color: props.disabled ? theme.colors.textTertiary : theme.colors.textPrimary,
            fontFamily: theme.typography.label.fontFamily,
            fontSize: 16, fontWeight: "500",
            lineHeight: 20,
          }}
        >
          {props.title}
        </Text>
        <Text
          selectable
          style={{
            color: props.disabled ? theme.colors.textMuted : theme.colors.textSecondary,
            fontFamily: theme.typography.body.fontFamily,
            fontSize: 13,
            lineHeight: 18,
          }}
        >
          {props.description}
        </Text>
      </View>
      <Switch accessibilityLabel={props.title}
        disabled={props.disabled}
        ios_backgroundColor={withAlpha(theme.colors.textPrimary, 0.18)}
        onValueChange={props.onValueChange}
        thumbColor={theme.colors.textPrimary}
        {...WEB_THUMB}
        trackColor={{
          false: withAlpha(theme.colors.textPrimary, 0.16),
          true: theme.colors.accentSuccess,
        }}
        value={props.value}
      />
    </View>
  );
}

function InlineNotice({ children, tone = "default" }: { children: string; tone?: "default" | "error" | "success" }) {
  const color =
    tone === "error"
      ? theme.colors.statusErrorMuted
      : tone === "success"
        ? theme.colors.accentAmber
        : theme.colors.textSecondary;

  return (
    <Text
      selectable
      style={{
        color,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: theme.typography.body.fontSize,
        lineHeight: theme.typography.body.lineHeight,
      }}
    >
      {children}
    </Text>
  );
}

export default function EmailPreferencesRoute() {
  const { mode, status, userEmail } = useAuth();
  const { error, isLoading, isSaving, preferences, savePreferences } = useEmailPreferences();
  const [draft, setDraft] = useState<EmailPreferencesUpdate>(buildDefaultDraft);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!preferences) {
      return;
    }

    setDraft({
      allNonServiceEmailEnabled: preferences.allNonServiceEmailEnabled,
      boardProgressEnabled: preferences.boardProgressEnabled,
      habitCoachingEnabled: preferences.habitCoachingEnabled,
      productNewsEnabled: preferences.productNewsEnabled,
    });
  }, [preferences]);

  const hasChanges = useMemo(() => {
    if (!preferences) {
      return false;
    }

    return (
      draft.allNonServiceEmailEnabled !== preferences.allNonServiceEmailEnabled ||
      draft.boardProgressEnabled !== preferences.boardProgressEnabled ||
      draft.habitCoachingEnabled !== preferences.habitCoachingEnabled ||
      draft.productNewsEnabled !== preferences.productNewsEnabled
    );
  }, [draft, preferences]);

  if (mode === "demo") {
    return <Redirect href="/profile" />;
  }

  // Opened from a link in an email: the saved sign-in is still being read.
  if (status === "loading") {
    return <BootScreen />;
  }

  if (status !== "signedIn") {
    return <Redirect href="/sign-in" />;
  }

  async function handleSave() {
    setSaveError(null);
    setStatusMessage(null);

    try {
      await savePreferences(draft);
      triggerPrimaryActionSuccessHaptic();
      setStatusMessage("Email preferences saved.");
    } catch (nextError) {
      triggerPrimaryActionFailureHaptic();
      setSaveError(nextError instanceof Error ? nextError.message : "Email preferences could not be saved.");
    }
  }

  function setMasterEnabled(value: boolean) {
    setDraft((current) => ({
      allNonServiceEmailEnabled: value,
      boardProgressEnabled: value
        ? current.boardProgressEnabled || (!current.habitCoachingEnabled && !current.productNewsEnabled)
        : false,
      habitCoachingEnabled: value
        ? current.habitCoachingEnabled || (!current.boardProgressEnabled && !current.productNewsEnabled)
        : false,
      productNewsEnabled: value
        ? current.productNewsEnabled || (!current.boardProgressEnabled && !current.habitCoachingEnabled)
        : false,
    }));
    setSaveError(null);
    setStatusMessage(null);
  }

  return (
    <ScreenScrollView contentContainerStyle={{ paddingTop: process.env.EXPO_OS === "web" ? theme.layout.scrollTop : 5 }} contentMaxWidth={560} safeAreaEdges={["top", "left", "right", "bottom"]}>
      <ScreenSection style={{ gap: 18 }}>
        <HeaderBackButton fallbackHref="/profile" />
        <StudioTitle title="Email preferences" />
        <View style={{ gap: 6 }}>
          <InlineNotice>Choose which updates to receive. Sign-in codes and security emails always stay on.</InlineNotice>
          {userEmail ? <InlineNotice>{userEmail}</InlineNotice> : null}
        </View>

        <GlassCard style={{ gap: 4, paddingHorizontal: 18, paddingVertical: 6 }}>
          {isLoading ? (
            <View style={{ alignItems: "center", flexDirection: "row", gap: 10, minHeight: 84 }}>
              <ActivityIndicator color={theme.colors.accentAmber} />
              <InlineNotice>Loading email preferences...</InlineNotice>
            </View>
          ) : error ? (
            <InlineNotice tone="error">
              {error instanceof Error ? error.message : "Email preferences could not be loaded."}
            </InlineNotice>
          ) : (
            <>
              <PreferenceRow
                description="Turns off all optional product and habit emails when disabled."
                onValueChange={setMasterEnabled}
                title="AddOne emails"
                value={draft.allNonServiceEmailEnabled}
              />
              <View style={{ height: 1, backgroundColor: withAlpha(theme.colors.textPrimary, 0.06) }} />
              <PreferenceRow
                description="Welcome, board progress, milestones, and restart notes."
                disabled={!draft.allNonServiceEmailEnabled}
                onValueChange={(value) => {
                  setDraft((current) => ({ ...current, boardProgressEnabled: value }));
                  setSaveError(null);
                  setStatusMessage(null);
                }}
                title="Board progress"
                value={draft.boardProgressEnabled}
              />
              <View style={{ height: 1, backgroundColor: withAlpha(theme.colors.textPrimary, 0.06) }} />
              <PreferenceRow
                description="Useful habit ideas and reset suggestions, roughly every two weeks."
                disabled={!draft.allNonServiceEmailEnabled}
                onValueChange={(value) => {
                  setDraft((current) => ({ ...current, habitCoachingEnabled: value }));
                  setSaveError(null);
                  setStatusMessage(null);
                }}
                title="Habit tips"
                value={draft.habitCoachingEnabled}
              />
              <View style={{ height: 1, backgroundColor: withAlpha(theme.colors.textPrimary, 0.06) }} />
              <PreferenceRow
                description="Product updates, new features, and launch news."
                disabled={!draft.allNonServiceEmailEnabled}
                onValueChange={(value) => {
                  setDraft((current) => ({ ...current, productNewsEnabled: value }));
                  setSaveError(null);
                  setStatusMessage(null);
                }}
                title="Product news"
                value={draft.productNewsEnabled}
              />
            </>
          )}
        </GlassCard>

        {saveError ? <InlineNotice tone="error">{saveError}</InlineNotice> : null}
        {statusMessage ? <InlineNotice tone="success">{statusMessage}</InlineNotice> : null}

        <Pressable
          accessibilityRole="button"
          disabled={!hasChanges || isSaving || isLoading}
          onPress={() => void handleSave()}
          style={{
            alignItems: "center",
            justifyContent: "center",
            minHeight: 54,
            borderRadius: theme.radius.sheet,
            borderCurve: "continuous",
            borderWidth: hasChanges ? 0 : 1,
            borderColor: withAlpha(theme.colors.textPrimary, 0.12),
            backgroundColor: hasChanges ? theme.colors.textPrimary : withAlpha(theme.colors.bgElevated, 0.88),
            opacity: isSaving ? 0.72 : 1,
          }}
        >
          {isSaving ? (
            <ActivityIndicator color={theme.colors.textInverse} />
          ) : (
            <Text
              style={{
                color: hasChanges ? theme.colors.textInverse : withAlpha(theme.colors.textPrimary, 0.62),
                fontFamily: theme.typography.label.fontFamily,
                fontSize: 16,
                lineHeight: 20,
              }}
            >
              Save preferences
            </Text>
          )}
        </Pressable>
      </ScreenSection>
    </ScreenScrollView>
  );
}
