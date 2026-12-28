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
import { Slider } from "@/components/ui/slider";
import { theme } from "@/constants/theme";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { withAlpha } from "@/lib/color";
import { deviceSettingsSectionPath } from "@/lib/device-routes";
import { getPaletteLabel } from "@/lib/device-settings";
import { HOLDS_A_NAME } from "@/lib/measure";
import { EMPTY_DEVICE_PALETTE_LABELS, usePaletteLabelStore } from "@/store/palette-label-store";

function PaletteRow({ active, colors, label, onEdit, onPress, renamed }: { active: boolean; colors: string[]; label: string; renamed: boolean; onEdit: () => void; onPress: () => void }) {
  // The pencil sits beside the row's own press area: inside it, VoiceOver could not reach it.
  return (
    <View {...(renamed ? HOLDS_A_NAME : null)} style={{ flexDirection: "row", alignItems: "center", marginRight: -12 }}>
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
      title="Colors and brightness"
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
                  renamed={paletteLabels[palette.id] !== undefined}
                />
              );
            })}
          </SettingsGroup>

          {device.inApp ? null : (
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
                    disabled={settings.isSavingSettings}
                    label="Brightness"
                    max={100}
                    maximumTrackTintColor={withAlpha(theme.colors.textPrimary, 0.16)}
                    min={0}
                    minimumTrackTintColor={theme.colors.textPrimary}
                    onChange={(brightness) => settings.setDraftPatch({ brightness })}
                    thumbTintColor={theme.colors.textPrimary}
                    value={settings.draft.brightness}
                  />
                  {settings.validation.brightness ? <SettingsNote tone="error">{settings.validation.brightness}</SettingsNote> : null}
                </View>
              )}
            </SettingsGroup>
          )}
        </>
      )}
    </DeviceSettingsScaffold>
  );
}
