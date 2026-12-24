import { useMemo } from "react";

import { BoardPhoto } from "@/components/board/board-photo";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { DeviceSettingsScaffold } from "@/components/settings/device-settings-scaffold";
import { DeviceTimezonePicker } from "@/components/settings/device-timezone-picker";
import { GoalPicker } from "@/components/settings/goal-picker";
import { HabitFields } from "@/components/settings/habit-fields";
import { buildBoardCells, getMergedPalette, isSimpleBoard } from "@/lib/board";
import { boardSupportsModes } from "@/lib/board-recipe";
import { readCurrentPhoneTimezone } from "@/lib/device-timezone";
import { DEFAULT_HABIT_NAME } from "@/lib/habit-details";

export default function DeviceSettingsRoutineRoute() {
  const device = useRoutedDevice();
  const cells = useMemo(() => buildBoardCells(device), [device]);
  const phoneTimezone = readCurrentPhoneTimezone();
  // Simple needs firmware that can switch modes; a board already Simple can always stay so.
  const canUseSimple = boardSupportsModes(device) || isSimpleBoard(device);

  return (
    <DeviceSettingsScaffold
      board={(settings) => <BoardPhoto cells={cells} palette={getMergedPalette(settings.draft.paletteId, settings.draft.customPalette)} />}
      boardOnPhone={false}
      device={device}
      title="Routine"
    >
      {(settings) => (
        <>
          <HabitFields
            disabled={settings.isSavingSettings}
            errors={{ minimum: settings.validation.minimumGoal, name: settings.validation.habitName }}
            namePlaceholder={DEFAULT_HABIT_NAME}
            onChange={(patch) =>
              settings.setDraftPatch({
                ...(patch.name === undefined ? null : { habitName: patch.name }),
                ...(patch.minimum === undefined ? null : { minimumGoal: patch.minimum }),
              })
            }
            showErrorsAtOnce
            value={{ minimum: settings.draft.minimumGoal, name: settings.draft.habitName }}
          />
          <GoalPicker
            canUseSimple={canUseSimple}
            disabled={settings.isSavingSettings}
            footer="Counts from this week on."
            mode={settings.draft.boardMode}
            onChange={({ mode, target }) => settings.setDraftPatch({ boardMode: mode, weeklyTarget: target })}
            target={settings.draft.weeklyTarget}
          />
          <DeviceTimezonePicker
            board={device}
            disabled={settings.isSavingSettings}
            errorText={settings.validation.timezone ?? null}
            onChange={(nextTimezone) => settings.setDraftPatch({ timezone: nextTimezone })}
            phoneTimezone={phoneTimezone}
            value={settings.draft.timezone}
          />
        </>
      )}
    </DeviceSettingsScaffold>
  );
}
