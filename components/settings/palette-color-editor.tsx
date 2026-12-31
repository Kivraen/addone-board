import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import ColorPicker, { HueSlider, Panel1 } from "reanimated-color-picker";

import { BoardPhoto } from "@/components/board/board-photo";
import { BoardBeside } from "@/components/layout/board-beside";
import { SETTINGS_PAGE_GAP, SettingsSectionTitle } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { Press } from "@/components/ui/press";
import { TextField } from "@/components/ui/text-field";
import { theme } from "@/constants/theme";
import { buildBoardCells, isSimpleBoard } from "@/lib/board";
import { addLocalDays } from "@/lib/board-layout";
import {
  DeviceSettingsDraft,
  EditablePaletteRole,
  areSettingsDraftsEqual,
  getDraftPalette,
  getEditablePaletteRoleColor,
  normalizeHexColor,
  resetPaletteToPreset,
  setEditablePaletteRoleColor,
} from "@/lib/device-settings";
import { withAlpha } from "@/lib/color";
import { usePaletteHistoryStore } from "@/store/palette-history-store";
import { AddOneDevice, BoardPalette } from "@/types/addone";

const PALETTE_PREVIEW_TODAY = {
  weekIndex: 0,
  dayIndex: 4,
} as const;

const PALETTE_PREVIEW_WEEKLY_TARGET = 3;

const PALETTE_PREVIEW_WEEKS: boolean[][] = [
  [true, false, true, true, false, false, false],
  [true, true, false, true, false, false, true],
  [false, true, true, false, true, false, true],
  [true, false, true, false, true, true, false],
  [true, true, false, false, true, false, true],
  [false, true, true, true, false, true, false],
  [true, false, false, true, true, false, true],
  [true, true, true, false, true, false, true],
  [false, true, false, true, true, true, false],
  [true, false, true, true, false, false, false],
  [false, true, true, false, true, false, false],
  [true, false, false, true, false, true, true],
  [false, true, false, true, true, true, true],
  [true, true, false, false, true, true, false],
  [false, false, true, true, false, true, false],
  [true, false, false, false, true, false, false],
  [false, true, true, false, false, true, false],
  [true, false, true, false, false, false, true],
  [false, true, false, false, false, false, false],
  [true, false, false, true, false, true, false],
  [false, false, true, false, true, false, true],
];

// A Simple board previews as Simple: the same sample days laid out 8 to a column, no status row.
function buildSimplePalettePreviewDevice(device: AddOneDevice, base: AddOneDevice): AddOneDevice {
  const sample = PALETTE_PREVIEW_WEEKS.flat();
  const dayLog: Record<string, boolean> = {};
  const span = 21 * 8 - 3;
  for (let offset = 0; offset < span; offset += 1) {
    dayLog[addLocalDays(base.logicalToday, -offset)] = sample[offset % sample.length];
  }

  return {
    ...base,
    anchorDate: addLocalDays(base.logicalToday, -(span - 1)),
    boardMode: "simple",
    dayLog,
    days: base.days.map((week) => week.map(() => false)),
    weekTargets: null,
  };
}

function buildPalettePreviewDevice(device: AddOneDevice): AddOneDevice {
  const preview = buildGoalPalettePreviewDevice(device);
  return isSimpleBoard(device) ? buildSimplePalettePreviewDevice(device, preview) : preview;
}

function buildGoalPalettePreviewDevice(device: AddOneDevice): AddOneDevice {
  const recordedDaysTotal = PALETTE_PREVIEW_WEEKS.reduce(
    (total, week) => total + week.filter(Boolean).length,
    0,
  );
  const successfulWeeksTotal = PALETTE_PREVIEW_WEEKS.slice(1).filter(
    (week) => week.filter(Boolean).length >= PALETTE_PREVIEW_WEEKLY_TARGET,
  ).length;

  return {
    ...device,
    dateGrid: undefined,
    days: PALETTE_PREVIEW_WEEKS.map((week) => [...week]),
    habitStartedOnLocal: null,
    historyEraStartedAt: null,
    isProjectedBeyondSnapshot: false,
    logicalToday: "2026-03-13",
    needsSnapshotRefresh: false,
    recordedDaysTotal,
    successfulWeeksTotal,
    today: { ...PALETTE_PREVIEW_TODAY },
    weeklyTarget: PALETTE_PREVIEW_WEEKLY_TARGET,
    weekTargets: Array.from({ length: 21 }, () => PALETTE_PREVIEW_WEEKLY_TARGET),
  };
}

export function PalettePreviewBoard({ device, palette }: { device: AddOneDevice; palette: BoardPalette }) {
  const cells = useMemo(() => buildBoardCells(buildPalettePreviewDevice(device)), [device]);
  return <BoardPhoto cells={cells} palette={palette} />;
}

// What each colour means on the board.
const ROLES: { label: string; role: EditablePaletteRole }[] = [
  { label: "Day", role: "on" },
  { label: "Week at goal", role: "weekSuccess" },
  { label: "Week missed", role: "weekFail" },
];

function QuickSwatches({
  activeColor,
  appliedColor,
  activeRole,
  onChange,
}: {
  activeColor: string;
  appliedColor: string;
  activeRole: EditablePaletteRole;
  onChange: (value: string) => void;
}) {
  const history = usePaletteHistoryStore((state) => state.appliedColorsByRole[activeRole] ?? []);
  const [availableWidth, setAvailableWidth] = useState(0);
  const swatchSize = 36;
  const swatchGap = 10;
  const visibleCount = availableWidth > 0 ? Math.max(1, Math.floor((availableWidth + swatchGap) / (swatchSize + swatchGap))) : 6;
  const swatches = useMemo(
    () => Array.from(new Set([appliedColor.toUpperCase(), ...history.map((color) => color.toUpperCase())])).slice(0, visibleCount),
    [appliedColor, history, visibleCount],
  );

  return (
    <View style={{ gap: 10 }}>
      <View style={{ paddingHorizontal: theme.layout.surfaceInset }}>
        <SettingsSectionTitle>Used before</SettingsSectionTitle>
      </View>

      <View
        onLayout={(event) => {
          const nextWidth = event.nativeEvent.layout.width;
          if (Math.abs(nextWidth - availableWidth) > 1) {
            setAvailableWidth(nextWidth);
          }
        }}
        style={{ flexDirection: "row", gap: swatchGap }}
      >
        {swatches.map((swatch) => {
          const selected = swatch.toUpperCase() === activeColor.toUpperCase();
          return (
            <Pressable
              accessibilityLabel={swatch}
              accessibilityRole="button"
              key={swatch}
              onPress={() => onChange(swatch)}
              style={{
                width: swatchSize,
                height: swatchSize,
                borderRadius: 10,
                borderCurve: "continuous",
                borderWidth: selected ? 2 : 1,
                borderColor: selected ? theme.colors.textPrimary : withAlpha(theme.colors.textPrimary, 0.08),
                backgroundColor: swatch,
              }}
            />
          );
        })}
      </View>
    </View>
  );
}

export function PaletteColorEditor({
  activeRole,
  appliedDraft,
  draft,
  device,
  onChangeRoleColor,
  onChangePaletteLabel,
  onResetPalette,
  onSelectRole,
  paletteBaseLabel,
  paletteLabel,
}: {
  activeRole: EditablePaletteRole;
  appliedDraft: DeviceSettingsDraft;
  draft: DeviceSettingsDraft;
  device: AddOneDevice;
  onChangeRoleColor: (role: EditablePaletteRole, color: string) => void;
  onChangePaletteLabel: (label: string, fallbackLabel: string) => void;
  onResetPalette: () => void;
  onSelectRole: (role: EditablePaletteRole) => void;
  paletteBaseLabel: string;
  paletteLabel: string;
}) {
  const [liveDraft, setLiveDraft] = useState<DeviceSettingsDraft | null>(null);
  const editorDraft = liveDraft ?? draft;
  const deferredEditorDraft = useDeferredValue(editorDraft);
  const draftPalette = useMemo(() => getDraftPalette(deferredEditorDraft), [deferredEditorDraft]);
  const activeColor = getEditablePaletteRoleColor(editorDraft, activeRole);
  const appliedColor = getEditablePaletteRoleColor(appliedDraft, activeRole);
  const [hexInput, setHexInput] = useState(activeColor);
  const [paletteNameInput, setPaletteNameInput] = useState(paletteLabel);
  const [pickerValue, setPickerValue] = useState(activeColor);
  const isPickerInteractingRef = useRef(false);

  useEffect(() => {
    setHexInput(activeColor);
    if (!isPickerInteractingRef.current) {
      setPickerValue(activeColor);
    }
  }, [activeColor, activeRole]);

  useEffect(() => {
    setPaletteNameInput(paletteLabel);
  }, [paletteLabel]);

  useEffect(() => {
    if (!liveDraft || isPickerInteractingRef.current) {
      return;
    }

    if (areSettingsDraftsEqual(liveDraft, draft)) {
      setLiveDraft(null);
    }
  }, [draft, liveDraft]);

  function applyRoleColorLocally(role: EditablePaletteRole, color: string) {
    const normalized = normalizeHexColor(color);
    if (!normalized) {
      return null;
    }

    setLiveDraft((current) => setEditablePaletteRoleColor(current ?? draft, role, normalized));
    return normalized;
  }

  function resetPaletteLocally() {
    setLiveDraft((current) => resetPaletteToPreset(current ?? draft));
  }

  return (
    <BoardBeside
      board={
        <PalettePreviewBoard
          device={{ ...device, customPalette: deferredEditorDraft.customPalette, paletteId: deferredEditorDraft.paletteId }}
          palette={draftPalette}
        />
      }
      gap={SETTINGS_PAGE_GAP}
    >
      <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: 8 }}>
        {ROLES.map(({ label, role }) => {
          const color = getEditablePaletteRoleColor(editorDraft, role);
          const selected = role === activeRole;
          return (
            <Press
              accessibilityLabel={`${label}, ${color}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              aria-checked={selected}
              key={role}
              onPress={() => onSelectRole(role)}
              style={{
                flex: 1,
                alignItems: "center",
                gap: 10,
                paddingVertical: 14,
                borderRadius: 18,
                borderCurve: "continuous",
                backgroundColor: withAlpha(theme.colors.textPrimary, selected ? 0.13 : 0.045),
              }}
            >
              <View style={{ width: 30, height: 30, borderRadius: 8, borderCurve: "continuous", borderWidth: 1, borderColor: withAlpha(theme.colors.textPrimary, 0.16), backgroundColor: color }} />
              <Text numberOfLines={1} style={{ color: selected ? theme.colors.textPrimary : theme.colors.textSecondary, fontSize: 13, lineHeight: 17, fontWeight: "500" }}>
                {label}
              </Text>
            </Press>
          );
        })}
      </View>

      <ColorPicker
        adaptSpectrum
        boundedThumb
        onChangeJS={(colors) => {
          isPickerInteractingRef.current = true;
          applyRoleColorLocally(activeRole, colors.hex.toUpperCase());
        }}
        onCompleteJS={(colors) => {
          isPickerInteractingRef.current = false;
          const normalized = applyRoleColorLocally(activeRole, colors.hex.toUpperCase());
          if (!normalized) {
            return;
          }

          setPickerValue(normalized);
          onChangeRoleColor(activeRole, normalized);
        }}
        style={{ gap: 18 }}
        thumbAnimationDuration={0}
        thumbScaleAnimationDuration={120}
        thumbSize={26}
        value={pickerValue}
      >
        <Panel1
          style={{
            width: "100%",
            height: 200,
            borderRadius: 18,
          }}
        />
        {/* Always the full rainbow: with the picker's adaptSpectrum the bar takes on the
            current saturation and brightness, so a white or black colour turned it into a
            plain white or black bar. */}
        <HueSlider adaptSpectrum={false} style={{ borderRadius: 14, width: "100%" }} />
      </ColorPicker>

      <QuickSwatches
        activeColor={activeColor}
        activeRole={activeRole}
        appliedColor={appliedColor}
        onChange={(next) => {
          const normalized = applyRoleColorLocally(activeRole, next);
          if (!normalized) {
            return;
          }

          setPickerValue(normalized);
          onChangeRoleColor(activeRole, normalized);
        }}
      />

      <View style={{ gap: 24 }}>
        <TextField
          autoCapitalize="characters"
          autoCorrect={false}
          label="Color code"
          onChangeText={(value) => {
            setHexInput(value.toUpperCase());
            const normalized = normalizeHexColor(value);
            if (normalized) {
              applyRoleColorLocally(activeRole, normalized);
              setPickerValue(normalized);
              onChangeRoleColor(activeRole, normalized);
            }
          }}
          placeholder="#FFFFFF"
          value={hexInput}
        />
        <TextField
          autoCorrect={false}
          label="Name"
          onChangeText={(value) => {
            setPaletteNameInput(value);
            onChangePaletteLabel(value, paletteBaseLabel);
          }}
          placeholder={paletteBaseLabel}
          value={paletteNameInput}
        />
      </View>

      <Button
        label={`Reset ${paletteLabel}`}
        onPress={() => {
          resetPaletteLocally();
          onResetPalette();
        }}
        tone="secondary"
      />
    </BoardBeside>
  );
}
