import { useEffect, useMemo, useState } from "react";
import { FlatList } from "react-native";

import { Segmented } from "@/components/community/community-ui";
import { SettingsDivider, SettingsChoiceRow, SettingsGroup, SettingsNote, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { PickerSheet } from "@/components/ui/picker-sheet";
import { TextField } from "@/components/ui/text-field";
import {
  getDeviceTimezoneStatus,
  getSupportedFixedOffsetTimezones,
  getSupportedRegionalTimezones,
  resolvePhoneTimezoneForDevice,
} from "@/lib/device-timezone";

type TimezonePickerMode = "fixed-offset" | "regional";

function pickerModeForValue(value: string): TimezonePickerMode {
  return getDeviceTimezoneStatus(value).kind === "fixed-offset" ? "fixed-offset" : "regional";
}

/** The board's time zone as a settings row; the list opens as a sheet. */
export function DeviceTimezonePicker({
  disabled = false,
  errorText,
  onChange,
  phoneTimezone,
  value,
}: {
  disabled?: boolean;
  errorText?: string | null;
  onChange: (value: string) => void;
  phoneTimezone: string;
  value: string;
}) {
  const currentStatus = useMemo(() => getDeviceTimezoneStatus(value), [value]);
  const phoneResolution = useMemo(() => resolvePhoneTimezoneForDevice(phoneTimezone), [phoneTimezone]);
  const [isVisible, setIsVisible] = useState(false);
  const [mode, setMode] = useState<TimezonePickerMode>(pickerModeForValue(value));
  const [searchQuery, setSearchQuery] = useState("");
  const isWeb = process.env.EXPO_OS === "web";

  useEffect(() => {
    setMode(pickerModeForValue(value));
  }, [value]);

  const options = useMemo(() => {
    const available = mode === "regional" ? getSupportedRegionalTimezones() : getSupportedFixedOffsetTimezones();
    const query = searchQuery.trim().toLowerCase();
    return query ? available.filter((option) => option.searchLabel.includes(query) || option.label.toLowerCase().includes(query)) : available;
  }, [mode, searchQuery]);

  const phoneNote = isWeb ? phoneResolution.note.replace(/^Phone/, "Browser") : phoneResolution.note;
  const matchesPhone = currentStatus.value === phoneResolution.resolvedValue;
  const close = () => {
    setIsVisible(false);
    setSearchQuery("");
  };

  return (
    <>
      <SettingsGroup
        footer={errorText ?? currentStatus.warning ?? (phoneResolution.usesFallback ? phoneNote : "The board starts a new day by this clock.")}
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
            ? "U.S. zones, Warsaw and Kyiv, with summer time. For anywhere else, use a fixed offset."
            : "Stays the same all year, without summer time."}
        </SettingsNote>
        <TextField autoCapitalize="none" autoCorrect={false} label="" accessibilityLabel="Search" onChangeText={setSearchQuery} placeholder="Search" value={searchQuery} />

        <FlatList
          ItemSeparatorComponent={SettingsDivider}
          ListEmptyComponent={<SettingsNote>No match. Try a fixed offset.</SettingsNote>}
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
