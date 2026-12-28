import * as Clipboard from "expo-clipboard";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { Notice } from "@/components/community/community-ui";
import { StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { BoardPhoto } from "@/components/board/board-photo";
import { BoardBeside } from "@/components/layout/board-beside";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import { SetupNumberedSteps } from "@/components/setup/setup-flow";
import { Button } from "@/components/ui/button";
import { theme } from "@/constants/theme";
import { boardPalettes } from "@/constants/palettes";
import { startupMarkCells } from "@/lib/startup-mark";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { USB_SETUP_URL } from "@/lib/setup/hotspot-pairing";
import { browserCanReachUsb, WEB_SETUP_URL } from "@/lib/web-setup";

const TITLES = { add: "Set up your board", reconnect: "Reconnect your board", wifi: "Reset Wi‑Fi settings" };

// Web only. The phone app sets a board up over the board's own Wi-Fi hotspot, which a
// browser cannot join. Browsers use the USB setup page, served beside the web app.
export function WebUsbSetupNotice({ kind }: { kind: "add" | "reconnect" | "wifi" }) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const wide = isWideWebLayout(useWindowDimensions().width);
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
    <ScreenScrollView contentMaxWidth={theme.layout.narrowContentWidth} {...(wide ? WIDE_PAGE : null)}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ gap: 26 }}>
        <StudioHeader
          left={<StudioBack onPress={close} />}
          title={TITLES[kind]}
        />
        <BoardBeside board={<BoardPhoto cells={startupMarkCells} palette={boardPalettes[0]} />} gap={26} onPhone={false}>
          {usb ? null : (
            <Text style={{ color: theme.colors.textSecondary, fontSize: 16, lineHeight: 23 }}>
              This browser can’t reach USB devices, so this one step needs a computer.
            </Text>
          )}
          <SetupNumberedSteps steps={steps} />
          <Notice text={kind === "add" ? WIRED_BOARD_FIRST : `${WIRED_BOARD_FIRST} ${OPEN_CASE}`} tone="info" />
          <View style={{ gap: 12 }}>
            <Button
              label={usb ? "Open setup" : copied ? "Link copied" : "Copy the setup link"}
              onPress={usb ? openSetup : copyLink}
            />
            {usb ? null : <Button label="Open setup here anyway" onPress={openSetup} tone="secondary" />}
          </View>
        </BoardBeside>
      </View>
    </ScreenScrollView>
  );
}

// The same words as on the setup page's first screen (START in web/setup/src/copy.ts).
const WIRED_BOARD_FIRST =
  "Unplug the board's 5 V supply before you plug in USB.";

// The case has no opening for USB. The iPhone app needs no cable.
const OPEN_CASE = "The USB socket is inside, so a closed case has to be opened. The iPhone app may do this without a cable.";
