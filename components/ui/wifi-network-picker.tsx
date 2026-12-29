import { ActivityIndicator, FlatList } from "react-native";

import { SettingsChoiceRow, SettingsDivider, SettingsNote } from "@/components/settings/device-settings-scaffold";
import { PickerSheet } from "@/components/ui/picker-sheet";
import { theme } from "@/constants/theme";
import type { DeviceApScannedNetwork } from "@/types/addone";

function signalLabel(rssi: number | null) {
  if (rssi === null || !Number.isFinite(rssi)) return "Unknown signal";
  if (rssi >= -55) return "Strong signal";
  if (rssi >= -67) return "Good signal";
  if (rssi >= -75) return "Fair signal";
  return "Weak signal";
}

export function WifiNetworkPicker({
  isScanning,
  networks,
  onClose,
  onSelect,
  selectedSsid,
  visible,
}: {
  isScanning: boolean;
  networks: DeviceApScannedNetwork[];
  onClose: () => void;
  onSelect: (network: DeviceApScannedNetwork) => void;
  selectedSsid: string;
  visible: boolean;
}) {
  return (
    <PickerSheet onClose={onClose} title="Choose Wi‑Fi" visible={visible}>
      {isScanning ? <ActivityIndicator color={theme.colors.textPrimary} /> : null}
      <FlatList
        alwaysBounceVertical={false}
        ItemSeparatorComponent={SettingsDivider}
        ListEmptyComponent={<SettingsNote>No networks yet. You can type the name instead.</SettingsNote>}
        contentContainerStyle={{ paddingBottom: 32 }}
        data={networks}
        keyExtractor={(item) => item.ssid}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <SettingsChoiceRow
            detail={item.secure ? signalLabel(item.rssi) : `${signalLabel(item.rssi)}, no password`}
            disabled={isScanning}
            holdsName
            onPress={() => onSelect(item)}
            selected={selectedSsid === item.ssid}
            title={item.ssid}
          />
        )}
        showsVerticalScrollIndicator={false}
      />
    </PickerSheet>
  );
}
