import { useReducedMotion } from "react-native-reanimated";

import { StackMotion } from "@/components/app/stack-motion";
import { Stack, useRouter } from "expo-router";
import { useIsFocused, useNavigation, usePreventRemove } from "expo-router/react-navigation";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";

import { showDialog } from "@/lib/dialog";
import { showProblem } from "@/lib/problem-dialog";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { ScreenView } from "@/components/layout/screen-frame";
import { theme } from "@/constants/theme";
import { useDeviceActions } from "@/hooks/use-devices";
import { useSwipeBackLock } from "@/hooks/use-swipe-back-lock";
import { useWebUnsavedGuard } from "@/hooks/use-web-unsaved-guard";
import { settingsSaveProblem } from "@/lib/device-command-messages";
import { buildSettingsSave, validateSettingsDraft } from "@/lib/device-settings";
import { deviceSettingsPath } from "@/lib/device-routes";
import { HAS_NATIVE_BAR, PAGE_BAR } from "@/lib/page-bar-options";
import { hasUnsentChanges, isStillSending, useDeviceSettingsDraftStore } from "@/store/device-settings-draft-store";

export default function DeviceSettingsLayout() {
  const reduced = useReducedMotion();
  const router = useRouter();
  const device = useRoutedDevice();
  const { saveSettingsDraft } = useDeviceActions();
  const baseDraft = useDeviceSettingsDraftStore((state) => state.baseDraft);
  const clearDraft = useDeviceSettingsDraftStore((state) => state.clearDraft);
  const draft = useDeviceSettingsDraftStore((state) => state.draft);
  const resetToBase = useDeviceSettingsDraftStore((state) => state.resetToBase);
  const draftDeviceId = useDeviceSettingsDraftStore((state) => state.deviceId);
  const [guardDeviceId, setGuardDeviceId] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const hasUnsent = useDeviceSettingsDraftStore(hasUnsentChanges);
  // Under another board's settings this page has nothing to ask: that board's changes are in the open there.
  const focused = useIsFocused();
  const isOtherDraftUnsent = hasUnsent && draftDeviceId !== device.id;
  // Its own question lies over the page and takes the focus: until that is answered, it has asked.
  const hasCrossDeviceDirtyDraft = isOtherDraftUnsent && (focused || guardDeviceId === device.id);
  const save = useMemo(() => (baseDraft && draft ? buildSettingsSave(baseDraft, draft) : null), [baseDraft, draft]);
  const draftIsValid = useMemo(() => (draft ? validateSettingsDraft(draft).isValid : false), [draft]);

  // The draft lives in memory: moving between screens keeps it, a reload does not.
  useWebUnsavedGuard(hasUnsent);

  // Leaving the settings of this board, from its first page, with changes it was never sent.
  const navigation = useNavigation();
  const [leavingForHome, setLeavingForHome] = useState(false);
  const holdsPage = hasUnsent && draftDeviceId === device.id;
  usePreventRemove(holdsPage, ({ repeat }) => {
    showDialog("Discard changes?", device.inApp ? "Your changes aren’t saved yet. Stay and tap Apply to save them." : "The board doesn’t have your changes yet. Stay and tap Apply to send them.", [
      { style: "cancel", text: "Stay" },
      {
        style: "destructive",
        text: "Discard",
        onPress: () => {
          resetToBase();
          if (navigation.canGoBack()) {
            repeat();
          } else {
            setLeavingForHome(true);
          }
        },
      },
    ]);
  });
  useSwipeBackLock(holdsPage);

  // Opened by its address there is no earlier page: leave once nothing holds this one back.
  useEffect(() => {
    if (leavingForHome && !holdsPage) router.replace("/");
  }, [holdsPage, leavingForHome, router]);

  useEffect(() => {
    if (!hasCrossDeviceDirtyDraft) {
      // While they are on their way the question stays answered, also when the board refuses.
      if (guardDeviceId && !isApplying) {
        setGuardDeviceId(null);
      }
      return;
    }

    if (guardDeviceId === device.id || !draftDeviceId) {
      return;
    }

    setGuardDeviceId(device.id);
    const previousDeviceId = draftDeviceId;
    const canApply = draftIsValid && !!save && !!draft;

    showDialog(
      "Another board has unsent changes",
      canApply
        ? "Apply or discard them before you open this board."
        : "They can’t be applied as they are. Go back to change them, or discard them.",
      [
        {
          style: "cancel",
          text: "Go back",
          onPress: () => {
            router.replace(deviceSettingsPath(previousDeviceId));
          },
        },
        {
          style: "destructive",
          text: "Discard",
          onPress: () => {
            clearDraft();
          },
        },
        ...(canApply
          ? [
              {
                text: "Apply",
                onPress: () => {
                  const { endSending, markCommitted, startSending } = useDeviceSettingsDraftStore.getState();
                  setIsApplying(true);
                  startSending(previousDeviceId, draft);
                  // The whole draft, as Apply on the board's own page sends it: the name and the goal, too.
                  void saveSettingsDraft({ ...save.values, deviceId: previousDeviceId })
                    .then(() => {
                      if (!isStillSending(previousDeviceId, draft)) return;
                      // What was changed on that board since stays unsaved.
                      markCommitted(previousDeviceId, draft);
                      endSending(previousDeviceId);
                    })
                    .catch((error) => {
                      if (!isStillSending(previousDeviceId, draft)) return;
                      endSending(previousDeviceId);
                      showProblem(
                        "Couldn't apply changes",
                        settingsSaveProblem(error, { areChangesKept: true }),
                        error,
                      );
                      router.replace(deviceSettingsPath(previousDeviceId));
                    })
                    .finally(() => {
                      setIsApplying(false);
                      // Back here with something unsent again: ask again.
                      setGuardDeviceId(null);
                    });
                },
              },
            ]
          : []),
      ],
    );
  }, [clearDraft, device.id, draft, draftDeviceId, draftIsValid, guardDeviceId, hasCrossDeviceDirtyDraft, isApplying, router, save, saveSettingsDraft]);

  if (hasCrossDeviceDirtyDraft || isApplying) {
    return (
      <ScreenView contentMaxWidth={theme.layout.narrowContentWidth}>
        <View style={{ flex: 1, justifyContent: "center", gap: 10 }}>
          {isApplying ? <ActivityIndicator color={theme.colors.textSecondary} /> : null}
          <Text
            style={{
              color: theme.colors.textPrimary,
              fontFamily: theme.typography.title.fontFamily,
              fontSize: theme.typography.title.fontSize,
              lineHeight: theme.typography.title.lineHeight,
              textAlign: "center",
            }}
          >
            {isApplying ? "Applying…" : "Another board has unsent changes"}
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
            {isApplying ? "Your changes are on their way to the other board." : "Apply or discard them first."}
          </Text>
        </View>
      </ScreenView>
    );
  }

  return (
    <StackMotion>
      <Stack
        screenOptions={{
          animation: reduced ? "none" : "default",
          contentStyle: { backgroundColor: theme.colors.bgBase },
          headerBackButtonDisplayMode: "minimal",
          headerShadowVisible: false,
          headerStyle: { backgroundColor: theme.colors.bgBase },
          headerTintColor: theme.colors.textPrimary,
          headerTitleAlign: "left",
          ...(HAS_NATIVE_BAR ? PAGE_BAR : null),
        }}
      />
    </StackMotion>
  );
}
