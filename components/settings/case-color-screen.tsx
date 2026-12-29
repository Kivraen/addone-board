import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import ColorPicker, { HueSlider, Panel1 } from "reanimated-color-picker";

import { BoardCase } from "@/components/board/board-case";
import { BoardPhoto } from "@/components/board/board-photo";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { DeviceSettingsScaffold, SettingsNote } from "@/components/settings/device-settings-scaffold";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Shows } from "@/components/ui/shows";
import { TextField } from "@/components/ui/text-field";
import { theme } from "@/constants/theme";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { onAccent } from "@/lib/accent";
import { CASE_COLORS, type CaseColor } from "@/lib/case-color";
import { withAlpha } from "@/lib/color";
import { normalizeHexColor } from "@/lib/device-settings";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { useCaseColor } from "@/hooks/use-case-color";
import { useCaseColors } from "@/store/case-color";

function Dot({ color, name, onPress, selected }: { color: string; name: string; onPress: () => void; selected: boolean }) {
  return (
    <Press
      accessibilityLabel={name}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      onPress={onPress}
      style={{ padding: 4 }}
    >
      <View style={{ width: 36, height: 36, borderRadius: 18, padding: 5 }}>
        <Shows on={selected} style={{ position: "absolute", inset: 0, borderRadius: 18, borderWidth: 2, borderColor: theme.colors.textPrimary }} />
        <View style={{ flex: 1, borderRadius: 15, borderWidth: 1, borderColor: withAlpha(theme.colors.textPrimary, 0.16), backgroundColor: color, alignItems: "center", justifyContent: "center" }}>
          <Shows on={selected}>
            <Icon color={onAccent(color)} name="check" size={12} weight="semibold" />
          </Shows>
        </View>
      </View>
    </Press>
  );
}

/** The color a board was printed in, so that the app shows the one on the shelf. Nothing goes to the board. */
export function CaseColorScreen() {
  const device = useRoutedDevice();
  const color = useCaseColor(device);
  const save = useCaseColors((state) => state.pick);
  const cells = useMemo(() => buildBoardCells(device), [device]);
  const shown = CASE_COLORS.find((entry) => entry.color === color)?.swatch ?? color ?? "";
  // While a finger is on the picker, only the drawn board follows; it is saved when the finger lifts.
  const [dragged, setDragged] = useState<string | null>(null);
  const [picker, setPicker] = useState(shown);
  const [code, setCode] = useState(shown);

  function choose(next: CaseColor, swatch: string) {
    save(device.id, next);
    setDragged(null);
    setPicker(swatch);
    setCode(swatch);
  }

  return (
    <DeviceSettingsScaffold
      board={(settings) => (
        <BoardCase color={dragged ?? undefined} device={device}>
          <BoardPhoto cells={cells} palette={getMergedPalette(settings.draft.paletteId, settings.draft.customPalette)} />
        </BoardCase>
      )}
      device={device}
      showHeaderApply={false}
      title="Case color"
    >
      {() => (
        <>
          <SettingsNote>Any color, to match what your case was printed in.</SettingsNote>
          <ColorPicker
            adaptSpectrum
            boundedThumb
            onChangeJS={({ hex }) => {
              const next = hex.slice(0, 7).toUpperCase();
              setDragged(next);
              setCode(next);
            }}
            onCompleteJS={({ hex }) => {
              const next = hex.slice(0, 7).toUpperCase();
              choose(next, next);
            }}
            style={{ gap: 18 }}
            thumbAnimationDuration={0}
            thumbSize={26}
            value={picker}
          >
            <Panel1 style={{ width: "100%", height: 180, borderRadius: 18 }} />
            <HueSlider adaptSpectrum={false} style={{ borderRadius: 14, width: "100%" }} />
          </ColorPicker>
          <View accessibilityLabel="Quick picks" accessibilityRole="radiogroup" style={{ flexDirection: "row", justifyContent: "space-between", marginVertical: -8 }}>
            {CASE_COLORS.map((entry) => (
              <Dot
                color={entry.swatch}
                key={entry.name}
                name={entry.name}
                onPress={() => {
                  triggerNavigationHaptic();
                  choose(entry.color, entry.swatch);
                }}
                selected={!dragged && entry.color === color}
              />
            ))}
          </View>
          <TextField
            autoCapitalize="characters"
            autoCorrect={false}
            label="Color code"
            onChangeText={(value) => {
              const next = normalizeHexColor(value);
              if (next) {
                choose(next, next);
              }
              setCode(value.toUpperCase());
            }}
            placeholder="#FFFFFF"
            value={code}
          />
        </>
      )}
    </DeviceSettingsScaffold>
  );
}
