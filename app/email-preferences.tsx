import { Redirect } from "expo-router";
import { useEffect, useMemo, useState } from "react";

import { BootScreen } from "@/components/app/boot-screen";
import { CommunityScreen, Notice } from "@/components/community/community-ui";
import { SettingsGroup, SettingsSwitchRow } from "@/components/settings/device-settings-scaffold";
import { useAuth } from "@/hooks/use-auth";
import { useEmailPreferences } from "@/hooks/use-email-preferences";
import { announce } from "@/lib/announce";
import { plainProblem } from "@/lib/device-command-messages";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { EmailPreferencesUpdate } from "@/types/addone";

function buildDefaultDraft(): EmailPreferencesUpdate {
  return {
    allNonServiceEmailEnabled: false,
    boardProgressEnabled: false,
    habitCoachingEnabled: false,
    productNewsEnabled: false,
  };
}

export default function EmailPreferencesRoute() {
  const { mode, status, userEmail } = useAuth();
  const { error, isLoading, isSaving, preferences, savePreferences } = useEmailPreferences();
  const [draft, setDraft] = useState<EmailPreferencesUpdate>(buildDefaultDraft);
  // The button says so until something is changed again.
  const [isSaved, setIsSaved] = useState(false);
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

    try {
      await savePreferences(draft);
      triggerPrimaryActionSuccessHaptic();
      setIsSaved(true);
      announce("Saved");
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
    setIsSaved(false);
  }

  function change(patch: Partial<EmailPreferencesUpdate>) {
    setDraft((current) => ({ ...current, ...patch }));
    setSaveError(null);
    setIsSaved(false);
  }

  return (
    <CommunityScreen
      action={{ busy: isSaving, disabled: !hasChanges || isLoading, label: isSaved && !hasChanges ? "Saved" : "Save", onPress: () => void handleSave(), type: "step" }}
      fallbackHref="/settings"
      loading={isLoading && "Loading email preferences"}
      title="Emails"
    >
      {error ? (
        <Notice text={plainProblem(error, "Email preferences could not be loaded. Open this page again.")} tone="error" />
      ) : (
        <>
          {saveError ? <Notice text={saveError} tone="error" /> : null}
          <SettingsGroup footer={`${userEmail ? `Sent to ${userEmail}. ` : ""}Sign-in codes and security emails always arrive.`}>
            <SettingsSwitchRow onChange={setMasterEnabled} title="Emails from AddOne" value={draft.allNonServiceEmailEnabled} />
          </SettingsGroup>
          <SettingsGroup>
            <SettingsSwitchRow
              detail="Your progress, milestones and restarts."
              disabled={!draft.allNonServiceEmailEnabled}
              onChange={(value) => change({ boardProgressEnabled: value })}
              title="Board progress"
              value={draft.boardProgressEnabled}
            />
            <SettingsSwitchRow
              detail="Ideas for your habit, about every two weeks."
              disabled={!draft.allNonServiceEmailEnabled}
              onChange={(value) => change({ habitCoachingEnabled: value })}
              title="Habit tips"
              value={draft.habitCoachingEnabled}
            />
            <SettingsSwitchRow
              detail="New features and updates."
              disabled={!draft.allNonServiceEmailEnabled}
              onChange={(value) => change({ productNewsEnabled: value })}
              title="Product news"
              value={draft.productNewsEnabled}
            />
          </SettingsGroup>
        </>
      )}
    </CommunityScreen>
  );
}
