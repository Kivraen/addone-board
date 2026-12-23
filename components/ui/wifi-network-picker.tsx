import { ActivityIndicator, FlatList, Modal, Pressable, Text, View } from "react-native";

import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { DeviceApScannedNetwork } from "@/types/addone";

import { Ionicons } from "@expo/vector-icons";
import { useReducedMotion } from "react-native-reanimated";
import { IconButton } from "./icon-button";

function signalLabel(rssi: number | null) {
  if (rssi === null || !Number.isFinite(rssi)) {
    return "Unknown signal";
  }

  if (rssi >= -55) {
    return "Strong";
  }

  if (rssi >= -67) {
    return "Good";
  }

  if (rssi >= -75) {
    return "Fair";
  }

  return "Weak";
}

export function authModeLabel(authMode: string | null | undefined, secure: boolean) {
  if (!secure) {
    return "Open network";
  }

  switch (authMode) {
    case "wpa":
      return "WPA";
    case "wpa2":
      return "WPA2";
    case "wpa_wpa2":
      return "WPA/WPA2";
    case "wpa3":
      return "WPA3";
    case "wpa2_wpa3":
      return "WPA2/WPA3";
    case "enterprise":
      return "Enterprise";
    case "wep":
      return "WEP";
    default:
      return "Password required";
  }
}

function NetworkRow({
  disabled = false,
  network,
  onPress,
  selected,
}: {
  disabled?: boolean;
  network: DeviceApScannedNetwork;
  onPress: () => void;
  selected: boolean;
}) {
  return (
    <Pressable
      accessibilityLabel={`${network.ssid}, ${authModeLabel(network.authMode, network.secure)}, ${signalLabel(network.rssi)}`}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        borderRadius: theme.radius.card,
        borderWidth: 1,
        borderColor: selected ? withAlpha(theme.colors.accentAmber, 0.5) : withAlpha(theme.colors.textPrimary, 0.08),
        backgroundColor: selected ? withAlpha(theme.colors.accentAmber, 0.14) : withAlpha(theme.colors.bgBase, 0.76),
        opacity: disabled ? 0.5 : 1,
        paddingHorizontal: 14,
        paddingVertical: 14,
      }}
    >
      <View style={{ alignItems: "center", flexDirection: "row", gap: 12, justifyContent: "space-between" }}>
        <Ionicons name="wifi" size={21} color={selected ? theme.colors.accentSuccess : theme.colors.textSecondary} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text
            numberOfLines={1}
            style={{
              color: theme.colors.textPrimary,
              fontFamily: theme.typography.label.fontFamily,
              fontSize: 16,
              fontWeight: "500",
              lineHeight: theme.typography.label.lineHeight,
            }}
          >
            {network.ssid}
          </Text>
          <Text
            style={{
              color: theme.colors.textSecondary,
              fontFamily: theme.typography.body.fontFamily,
              fontSize: 14,
              lineHeight: theme.typography.body.lineHeight,
            }}
          >
            {authModeLabel(network.authMode, network.secure)} · {signalLabel(network.rssi)}
          </Text>
        </View>
        {selected ? (
          <Text
            style={{
              color: theme.colors.textPrimary,
              fontFamily: theme.typography.micro.fontFamily,
              fontSize: theme.typography.micro.fontSize,
              lineHeight: theme.typography.micro.lineHeight,
              letterSpacing: theme.typography.micro.letterSpacing,
              textTransform: "uppercase",
            }}
          >
            Selected
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

export function WifiNetworkList({
  isScanning = false,
  maxItems = 6,
  networks,
  onSelect,
  selectedSsid,
}: {
  isScanning?: boolean;
  maxItems?: number;
  networks: DeviceApScannedNetwork[];
  onSelect: (network: DeviceApScannedNetwork) => void;
  selectedSsid: string;
}) {
  return (
    <View style={{ gap: 8 }}>
      {networks.slice(0, maxItems).map((network) => (
        <NetworkRow
          key={network.ssid}
          disabled={isScanning}
          network={network}
          onPress={() => onSelect(network)}
          selected={selectedSsid === network.ssid}
        />
      ))}
    </View>
  );
}

interface WifiNetworkPickerProps {
  isScanning: boolean;
  networks: DeviceApScannedNetwork[];
  onClose: () => void;
  onSelect: (network: DeviceApScannedNetwork) => void;
  selectedSsid: string;
  visible: boolean;
}

export function WifiNetworkPicker({
  isScanning,
  networks,
  onClose,
  onSelect,
  selectedSsid,
  visible,
}: WifiNetworkPickerProps) {
  const reduced = useReducedMotion();
  return (
    <Modal animationType={reduced ? "none" : "fade"} transparent visible={visible} onRequestClose={onClose}>
      <View
        style={{
          alignItems: "center",
          backgroundColor: theme.colors.overlayScrim,
          flex: 1,
          justifyContent: "center",
          paddingHorizontal: 16,
          paddingVertical: 16,
        }}
      >
        <Pressable
          accessibilityLabel="Dismiss Wi-Fi picker"
          accessibilityRole="button"
          onPress={onClose}
          style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }}
        />
        <View
          style={{
            backgroundColor: theme.colors.bgElevated,
            borderRadius: theme.radius.card,
            borderCurve: "continuous",
            maxWidth: 520,
            gap: 14,
            maxHeight: "90%",
            paddingHorizontal: 16,
            paddingVertical: 18,
            width: "100%",
          }}
        >
          <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
            <Text
              style={{
                color: theme.colors.textPrimary,
                fontFamily: theme.typography.title.fontFamily,
                fontSize: 23,
                fontWeight: "600",
                letterSpacing: -0.6,
                flexShrink: 1,
                lineHeight: theme.typography.title.lineHeight,
              }}
            >
              Choose Wi‑Fi
            </Text>
            <IconButton accessibilityLabel="Close Wi-Fi picker" icon="close-outline" onPress={onClose} />
          </View>
          {isScanning ? <ActivityIndicator color={theme.colors.textPrimary} /> : null}
          {networks.length > 0 ? (
            <FlatList
              style={{ flexGrow: 0, flexShrink: 1 }}
              contentContainerStyle={{ gap: 8, paddingBottom: 4 }}
              data={networks}
              keyExtractor={(item) => item.ssid}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <NetworkRow
                  disabled={isScanning}
                  network={item}
                  onPress={() => onSelect(item)}
                  selected={selectedSsid === item.ssid}
                />
              )}
              showsVerticalScrollIndicator={false}
            />
          ) : (
            <Text
              style={{
                color: theme.colors.textSecondary,
                fontFamily: theme.typography.body.fontFamily,
                fontSize: 14,
                lineHeight: theme.typography.body.lineHeight,
              }}
            >
              No networks showed up yet. You can type the Wi‑Fi name manually.
            </Text>
          )}
        </View>
      </View>
    </Modal>
  );
}
