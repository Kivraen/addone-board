import Slider from "@react-native-community/slider";
import { useRouter } from "expo-router";
import { useMemo } from "react";
import { Pressable, View } from "react-native";

import { BoardPhoto } from "@/components/board/board-photo";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import {
  DeviceSettingsScaffold,
  SettingsChoiceRow,
  SettingsGroup,
  SettingsNote,
  SettingsRow,
  SettingsSwatchStrip,
  SettingsSwitchRow,
} from "@/components/settings/device-settings-scaffold";
import { Icon } from "@/components/ui/icon";
import { boardPalettes } from "@/constants/palettes";
import { theme } from "@/constants/theme";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { withAlpha } from "@/lib/color";
import { deviceSettingsSectionPath } from "@/lib/device-routes";
import { getPaletteLabel } from "@/lib/device-settings";
import { EMPTY_DEVICE_PALETTE_LABELS, usePaletteLabelStore } from "@/store/palette-label-store";

function PaletteRow({ active, colors, label, onEdit, onPress }: { active: boolean; colors: string[]; label: string; onEdit: () => void; onPress: () => void }) {
  // The pencil sits beside the row's own press area: inside it, VoiceOver could not reach it.
  return (
    <View style={{ flexDirection: "row", alignItems: "center", marginRight: -12 }}>
      <View style={{ flex: 1 }}>
        <SettingsChoiceRow onPress={onPress} selected={active} title={label} trailing={<SettingsSwatchStrip colors={colors} />} />
      </View>
      <Pressable
        accessibilityLabel={`Edit ${label}`}
        accessibilityRole="button"
        onPress={onEdit}
        style={({ pressed }) => ({ width: 44, height: 44, marginLeft: 6, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.5 : 1 })}
      >
        <Icon color={theme.colors.textSecondary} name="edit" size={18} />
      </Pressable>
    </View>
  );
}

export default function DeviceSettingsAppearanceRoute() {
  const device = useRoutedDevice();
  const router = useRouter();
  const paletteLabels = usePaletteLabelStore((state) => state.labelsByDeviceId[device.id] ?? EMPTY_DEVICE_PALETTE_LABELS);
  const cells = useMemo(() => buildBoardCells(device), [device]);

  return (
    <DeviceSettingsScaffold
      board={(settings) => <BoardPhoto cells={cells} palette={getMergedPalette(settings.draft.paletteId, settings.draft.customPalette)} />}
      device={device}
      title="Appearance"
    >
      {(settings) => (
        <>
          <SettingsGroup title="Colors">
            {boardPalettes.map((palette) => {
              const active = settings.draft.paletteId === palette.id;
              const colors = getMergedPalette(palette.id, active ? settings.draft.customPalette : {});
              return (
                <PaletteRow
                  active={active}
                  colors={[colors.dayOn, colors.weekSuccess, colors.weekFail]}
                  key={palette.id}
                  label={getPaletteLabel(palette.id, paletteLabels[palette.id] ?? palette.name)}
                  onEdit={() => {
                    if (!active) settings.setPalettePreset(palette.id);
                    router.push(deviceSettingsSectionPath(device.id, "colors"));
                  }}
                  onPress={() => settings.setPalettePreset(palette.id)}
                />
              );
            })}
          </SettingsGroup>

          <SettingsGroup title="Brightness">
            <SettingsSwitchRow
              detail="The board follows the light in the room."
              disabled={settings.isSavingSettings}
              onChange={(value) => settings.setDraftPatch({ autoBrightness: value })}
              title="Automatic"
              value={settings.draft.autoBrightness}
            />
            {settings.draft.autoBrightness ? null : (
              <View style={{ paddingBottom: 12 }}>
                <SettingsRow title="Level" value={`${settings.draft.brightness}%`} />
                <Slider
                  accessibilityLabel="Brightness"
                  disabled={settings.isSavingSettings}
                  maximumTrackTintColor={withAlpha(theme.colors.textPrimary, 0.16)}
                  maximumValue={100}
                  minimumTrackTintColor={theme.colors.textPrimary}
                  minimumValue={0}
                  onSlidingComplete={(value) => settings.setDraftPatch({ brightness: Math.round(value) })}
                  onValueChange={(value) => settings.setDraftPatch({ brightness: Math.round(value) })}
                  step={1}
                  thumbTintColor={theme.colors.textPrimary}
                  value={settings.draft.brightness}
                />
                {settings.validation.brightness ? <SettingsNote tone="error">{settings.validation.brightness}</SettingsNote> : null}
              </View>
            )}
          </SettingsGroup>
        </>
      )}
    </DeviceSettingsScaffold>
  );
}
