import { StudioHeader, StudioBack } from "@/components/app/studio-controls";
import { deviceSettingsPath } from "@/lib/device-routes";
import { Stack, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Alert, Pressable, Text, TextInput, View } from "react-native";

import { useRoutedDevice } from "@/components/devices/device-route-context";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import {
  SETTINGS_FIELD_GAP,
  SETTINGS_HEADER_GAP,
  SETTINGS_PAGE_GAP,
  SETTINGS_SURFACE_GAP,
  SettingsFieldLabel,
  SettingsNote,
  SettingsSurface,
} from "@/components/settings/device-settings-scaffold";
import { ChoicePill } from "@/components/ui/choice-pill";
import { theme } from "@/constants/theme";
import { useDeviceActions } from "@/hooks/use-devices";
import { resolveBoardMode } from "@/lib/board";
import { boardSupportsModes } from "@/lib/board-recipe";
import {
  HABIT_NAME_MAX_LENGTH,
  MINIMUM_GOAL_MAX_LENGTH,
  MINIMUM_GOAL_PLACEHOLDER,
  normalizeHabitNameForSave,
  normalizeMinimumGoalForSave,
} from "@/lib/habit-details";
import { withAlpha } from "@/lib/color";
import type { BoardMode } from "@/types/addone";

function weeklyTargetLabel(value: number) {
  return value === 1 ? "1 day a week" : `${value} days a week`;
}

function CharacterCount({ current, max }: { current: number; max: number }) {
  return (
    <Text
      style={{
        color: theme.colors.textTertiary,
        fontFamily: theme.typography.micro.fontFamily,
        fontSize: theme.typography.micro.fontSize,
        lineHeight: theme.typography.micro.lineHeight,
        fontVariant: ["tabular-nums"],
      }}
    >
      {current}/{max}
    </Text>
  );
}

function PrimaryButton({
  disabled = false,
  label,
  onPress,
}: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 56,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: theme.radius.card,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.accentAmber, pressed ? 0.22 : 0.16),
        backgroundColor: withAlpha(theme.colors.accentAmber, pressed ? 0.16 : 0.12),
        opacity: disabled ? 0.45 : 1,
        transform: [{ scale: pressed && !disabled ? 0.988 : 1 }],
      })}
    >
      <Text
        style={{
          color: theme.colors.accentAmber,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: 18,
          lineHeight: 22,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export default function ResetHistoryRoute() {
  const device = useRoutedDevice();
  const router = useRouter();
  const { isResettingHistory, resetHistory } = useDeviceActions();
  const [habitNameInput, setHabitNameInput] = useState("");
  const [minimumGoalInput, setMinimumGoalInput] = useState("");
  const [weeklyTarget, setWeeklyTarget] = useState(device.weeklyTarget);
  // The new habit starts in the board's own mode unless another one is picked here.
  const [boardMode, setBoardMode] = useState<BoardMode>(() => resolveBoardMode(device));
  const canUseSimple = boardSupportsModes(device) || resolveBoardMode(device) === "simple";

  const [nameTouched, setNameTouched] = useState(false);
  const [goalTouched, setGoalTouched] = useState(false);
  const normalizedHabitName = normalizeHabitNameForSave(habitNameInput);
  const normalizedMinimumGoal = normalizeMinimumGoalForSave(minimumGoalInput);
  const validation = useMemo(
    () => ({
      habitName: habitNameInput.trim() ? null : "Enter a habit name for the new habit.",
      minimumGoal: normalizedMinimumGoal ? null : "Enter the daily minimum for the new habit.",
    }),
    [habitNameInput, normalizedMinimumGoal],
  );
  const canSubmit = !isResettingHistory && !validation.habitName && !validation.minimumGoal;

  async function handleSubmit() {
    if (!canSubmit) {
      return;
    }

    try {
      await resetHistory({
        boardMode,
        dailyMinimum: normalizedMinimumGoal,
        deviceId: device.id,
        habitName: normalizedHabitName,
        weeklyTarget,
      });

      Alert.alert("New habit started", "The board is ready for the new habit.", [
        {
          text: "OK",
          onPress: () => {
            router.replace("/");
          },
        },
      ]);
    } catch (error) {
      Alert.alert(
        "Couldn't reset history",
        error instanceof Error ? error.message : "The board could not start a new habit.",
      );
    }
  }

  return (
    <>
      <Stack.Screen
        options={{
          headerShown: false,
        }}
      />
      <ScreenScrollView
        contentContainerStyle={{ paddingTop: process.env.EXPO_OS === "web" ? theme.layout.scrollTop : 5 }}
        contentMaxWidth={theme.layout.narrowContentWidth}
        safeAreaEdges={["top", "left", "right", "bottom"]}
      >
        <View style={{ gap: SETTINGS_PAGE_GAP }}>
          <StudioHeader
            title="Start new habit"
            left={<StudioBack onPress={() => router.canGoBack() ? router.back() : router.replace(deviceSettingsPath(device.id))} />}
          />

          <SettingsSurface>
            <View style={{ gap: SETTINGS_SURFACE_GAP }}>
              <View style={{ gap: SETTINGS_FIELD_GAP }}>
                <View style={{ gap: SETTINGS_HEADER_GAP }}>
                  <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                    <SettingsFieldLabel>Habit name</SettingsFieldLabel>
                    <CharacterCount current={habitNameInput.length} max={HABIT_NAME_MAX_LENGTH} />
                  </View>
                  <SettingsNote>What would you like to track?</SettingsNote>
                </View>
                <TextInput
                  autoCapitalize="words"
                  editable={!isResettingHistory}
                  accessibilityLabel="Habit name"
                  multiline
                  scrollEnabled={false}
                  submitBehavior="blurAndSubmit"
                  returnKeyType="done"
                  maxLength={HABIT_NAME_MAX_LENGTH}
                  onBlur={() => setNameTouched(true)}
                  onChangeText={setHabitNameInput}
                  placeholder="Habit Name"
                  placeholderTextColor={theme.colors.textTertiary}
                  style={{
                    borderRadius: theme.radius.sheet,
                    borderWidth: 1,
                    borderColor: withAlpha(theme.colors.textPrimary, 0.08),
                    backgroundColor: withAlpha(theme.colors.bgBase, 0.84),
                    color: theme.colors.textPrimary,
                    fontFamily: theme.typography.body.fontFamily,
                    fontSize: theme.typography.body.fontSize,
                    paddingHorizontal: 16,
                    paddingVertical: 14,
                  }}
                  value={habitNameInput}
                />
                {nameTouched && validation.habitName ? <SettingsNote tone="error">{validation.habitName}</SettingsNote> : null}
              </View>

              <View style={{ gap: SETTINGS_FIELD_GAP }}>
                <View style={{ gap: SETTINGS_HEADER_GAP }}>
                  <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                    <SettingsFieldLabel>Daily minimum</SettingsFieldLabel>
                    <CharacterCount current={minimumGoalInput.length} max={MINIMUM_GOAL_MAX_LENGTH} />
                  </View>
                  <SettingsNote>Write the smallest version that still counts.</SettingsNote>
                </View>
                <TextInput
                  autoCapitalize="sentences"
                  editable={!isResettingHistory}
                  accessibilityLabel="Daily minimum"
                  multiline
                  scrollEnabled={false}
                  submitBehavior="blurAndSubmit"
                  returnKeyType="done"
                  maxLength={MINIMUM_GOAL_MAX_LENGTH}
                  onBlur={() => setGoalTouched(true)}
                  onChangeText={setMinimumGoalInput}
                  placeholder={MINIMUM_GOAL_PLACEHOLDER}
                  placeholderTextColor={theme.colors.textTertiary}
                  style={{
                    borderRadius: theme.radius.sheet,
                    borderWidth: 1,
                    borderColor: withAlpha(theme.colors.textPrimary, 0.08),
                    backgroundColor: withAlpha(theme.colors.bgBase, 0.84),
                    color: theme.colors.textPrimary,
                    fontFamily: theme.typography.body.fontFamily,
                    fontSize: theme.typography.body.fontSize,
                    paddingHorizontal: 16,
                    paddingVertical: 14,
                  }}
                  value={minimumGoalInput}
                />
                {goalTouched && validation.minimumGoal ? <SettingsNote tone="error">{validation.minimumGoal}</SettingsNote> : null}
              </View>
            </View>
          </SettingsSurface>

          <SettingsSurface>
            <View style={{ gap: SETTINGS_FIELD_GAP }}>
              <View style={{ gap: SETTINGS_HEADER_GAP }}>
                <SettingsFieldLabel>Goal</SettingsFieldLabel>
                <SettingsNote>
                  {boardMode === "simple" ? "No goal. The board lights one pixel per day." : `${weeklyTargetLabel(weeklyTarget)}.`}
                </SettingsNote>
              </View>
              {/* 6, not 8: all seven stay on one row on a 375 pt wide phone. */}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {Array.from({ length: 7 }, (_, index) => index + 1).map((target) => (
                  <ChoicePill
                    key={`reset-history-target-${target}`}
                    disabled={isResettingHistory}
                    label={String(target)}
                    onPress={() => {
                      setBoardMode("goal");
                      setWeeklyTarget(target);
                    }}
                    selected={boardMode === "goal" && weeklyTarget === target}
                  />
                ))}
              </View>
              {canUseSimple ? (
                <View style={{ flexDirection: "row" }}>
                  <ChoicePill
                    disabled={isResettingHistory}
                    label="None"
                    onPress={() => setBoardMode("simple")}
                    selected={boardMode === "simple"}
                  />
                </View>
              ) : null}
            </View>
          </SettingsSurface>

          <SettingsNote>Starting a new habit clears this board and restarts your totals. Your previous habit stays archived.</SettingsNote>
          <PrimaryButton
            disabled={!canSubmit}
            label={isResettingHistory ? "Starting…" : "Start new habit"}
            onPress={() => {
              void handleSubmit();
            }}
          />
        </View>
      </ScreenScrollView>
    </>
  );
}
