import * as Clipboard from "expo-clipboard";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import { theme } from "@/constants/theme";
import { USB_SETUP_URL } from "@/lib/setup/hotspot-pairing";
import { browserCanReachUsb, WEB_SETUP_URL } from "@/lib/web-setup";

// Web only. The phone app sets a board up over the board's own Wi-Fi hotspot, which a
// browser cannot join. Browsers use the USB setup page, served beside the web app.
export function WebUsbSetupNotice({ kind }: { kind: "add" | "reconnect" }) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const usb = browserCanReachUsb();

  function close() {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/");
  }

  const openSetup = () => window.location.assign(WEB_SETUP_URL);
  const copyLink = () => {
    void Clipboard.setStringAsync(USB_SETUP_URL).then(() => setCopied(true));
  };

  const steps = usb
    ? [
        "Plug the board into this device with a USB data cable.",
        kind === "add"
          ? "Open setup and follow the steps."
          : "Open setup and choose the new Wi‑Fi. Your days and habit stay.",
        "Come back here. The board is on your Home page.",
      ]
    : [
        "Open app.justadd.one/setup on a computer, in Chrome or Edge.",
        "Plug the board in with a USB data cable and sign in with the same email.",
        "Come back here. The board is on your Home page.",
      ];

  return (
    <ScreenScrollView contentMaxWidth={theme.layout.narrowContentWidth}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ gap: 26 }}>
        <StudioHeader
          left={<StudioBack onPress={close} />}
          title={kind === "add" ? "Set up your board" : "Reconnect your board"}
        />
        {usb ? null : (
          <Text style={{ color: theme.colors.textSecondary, fontSize: 16, lineHeight: 23 }}>
            This browser can’t reach USB devices, so this one step needs a computer.
          </Text>
        )}
        <Text style={{ color: theme.colors.accentAmber, fontSize: 16, lineHeight: 23 }}>{WIRED_BOARD_FIRST}</Text>
        <View style={{ gap: 18 }}>
          {steps.map((step, index) => (
            <View key={step} style={{ flexDirection: "row", gap: 14 }}>
              <View
                style={{
                  alignItems: "center",
                  backgroundColor: theme.colors.bgElevated,
                  borderRadius: 15,
                  height: 30,
                  justifyContent: "center",
                  width: 30,
                }}
              >
                <Text style={{ color: theme.colors.accentSuccess, fontSize: 15, fontWeight: "600" }}>{index + 1}</Text>
              </View>
              <Text style={{ color: theme.colors.textPrimary, flex: 1, fontSize: 17, lineHeight: 25, paddingTop: 2 }}>
                {step}
              </Text>
            </View>
          ))}
        </View>
        <View style={{ gap: 12 }}>
          <NoticeButton
            label={usb ? "Open setup" : copied ? "Link copied" : "Copy the setup link"}
            onPress={usb ? openSetup : copyLink}
            primary
          />
          {usb ? null : <NoticeButton label="Open setup here anyway" onPress={openSetup} />}
        </View>
      </View>
    </ScreenScrollView>
  );
}

// The same warning as the setup page's first screen (START.wired in web/setup/src/copy.ts).
const WIRED_BOARD_FIRST =
  "Is the board already wired to its lights? Unplug its 5 V supply first, then take the 5V and GPIO 5 plugs off the expansion board. Only then plug in USB.";

export function NoticeButton({
  disabled = false,
  label,
  onPress,
  primary = false,
}: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        alignItems: "center",
        backgroundColor: primary ? theme.colors.control : "transparent",
        borderColor: theme.colors.borderStrong,
        borderRadius: theme.radius.hero,
        borderWidth: primary ? 0 : 1,
        justifyContent: "center",
        minHeight: 56,
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      <Text
        style={{
          color: primary ? theme.colors.textInverse : theme.colors.textPrimary,
          fontSize: 17,
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
