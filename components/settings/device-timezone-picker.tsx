import { useEffect, useMemo, useState } from "react";
import { FlatList } from "react-native";

import { Segmented } from "@/components/community/community-ui";
import { SettingsDivider, SettingsChoiceRow, SettingsGroup, SettingsNote, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { PickerSheet } from "@/components/ui/picker-sheet";
import { TextField } from "@/components/ui/text-field";
import { type TimeZoneChoice, timeZonesFor, zoneCheckFor } from "@/lib/board-time-zones";
import {
  getDeviceTimezoneStatus,
  getSupportedFixedOffsetTimezones,
  resolvePhoneTimezoneForDevice,
} from "@/lib/device-timezone";

type TimezonePickerMode = "fixed-offset" | "regional";

function pickerModeForValue(value: string): TimezonePickerMode {
  return getDeviceTimezoneStatus(value).kind === "fixed-offset" ? "fixed-offset" : "regional";
}

/** The board's time zone as a settings row; the list opens as a sheet. */
export function DeviceTimezonePicker({
  board,
  disabled = false,
  errorText,
  onChange,
  phoneTimezone,
  value,
}: {
  /** Which zones are offered depends on the board's firmware. */
  board: { inApp?: boolean; knowsTimeZones?: boolean };
  disabled?: boolean;
  errorText?: string | null;
  onChange: (value: string) => void;
  phoneTimezone: string;
  value: string;
}) {
  const zones = timeZonesFor(board);
  const knows = zoneCheckFor(board);
  const currentStatus = getDeviceTimezoneStatus(value, { knows });
  const phoneResolution = resolvePhoneTimezoneForDevice(phoneTimezone, undefined, knows);
  const [isVisible, setIsVisible] = useState(false);
  const [mode, setMode] = useState<TimezonePickerMode>(pickerModeForValue(value));
  const [searchQuery, setSearchQuery] = useState("");
  const isWeb = process.env.EXPO_OS === "web";

  useEffect(() => {
    setMode(pickerModeForValue(value));
  }, [value]);

  const options = useMemo(() => {
    const available: readonly TimeZoneChoice[] = mode === "regional" ? zones : getSupportedFixedOffsetTimezones();
    const query = searchQuery.trim().toLowerCase();
    return query ? available.filter((option) => option.searchLabel.includes(query) || option.label.toLowerCase().includes(query)) : available;
  }, [mode, searchQuery, zones]);

  const phoneNote = isWeb ? phoneResolution.note.replace(/^Phone/, "Browser") : phoneResolution.note;
  const matchesPhone = currentStatus.value === phoneResolution.resolvedValue;
  const close = () => {
    setIsVisible(false);
    setSearchQuery("");
  };

  return (
    <>
      <SettingsGroup
        footer={errorText ?? currentStatus.warning ?? (phoneResolution.usesFallback ? phoneNote : board.inApp ? "A new day starts by this clock." : "The board starts a new day by this clock.")}
        title="Time zone"
      >
        <SettingsRow onPress={disabled ? undefined : () => setIsVisible(true)} title={currentStatus.label} />
        {matchesPhone ? null : (
          <SettingsRow
            onPress={disabled ? undefined : () => onChange(phoneResolution.resolvedValue)}
            title={isWeb ? "Use this browser’s time zone" : "Use this phone’s time zone"}
          />
        )}
      </SettingsGroup>

      <PickerSheet onClose={close} title="Time zone" visible={isVisible}>
        <Segmented
          onChange={setMode}
          options={[
            { label: "Regions", value: "regional" },
            { label: "Fixed offset", value: "fixed-offset" },
          ]}
          value={mode}
        />
        <SettingsNote>
          {mode === "regional"
            ? board.knowsTimeZones
              ? "Search a city or country. Summer time is included."
              : "U.S. zones, Warsaw and Kyiv, with summer time. Update your board to choose any other place."
            : "Stays the same all year, without summer time."}
        </SettingsNote>
        <TextField autoCapitalize="none" autoCorrect={false} label="" accessibilityLabel="Search" onChangeText={setSearchQuery} placeholder="Search" value={searchQuery} />

        <FlatList
          alwaysBounceVertical={false}
          ItemSeparatorComponent={SettingsDivider}
          ListEmptyComponent={<SettingsNote>No match. Try a big city in the same country.</SettingsNote>}
          contentContainerStyle={{ paddingBottom: 32 }}
          data={options}
          keyExtractor={(item) => item.value}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => {
            const selected = currentStatus.value === item.value;
            return (
              <SettingsChoiceRow
                disabled={disabled}
                onPress={() => {
                  onChange(item.value);
                  close();
                }}
                selected={selected}
                detail={item.detail}
                title={item.label}
              />
            );
          }}
          showsVerticalScrollIndicator={false}
        />
      </PickerSheet>
    </>
  );
}
