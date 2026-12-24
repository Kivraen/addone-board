import { Text, View } from "react-native";

import { Button } from "@/components/ui/button";
import { DialogHeading } from "@/components/ui/dialog-content";
import { Icon, type IconName } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { showSheet } from "@/lib/dialog";

const TITLE = "Your board is offline";

// In the order to try them. Most of the time the home has no internet and waiting is enough,
// so resetting the Wi-Fi stands last, and OK is the inviting button.
const CHECKS: { icon: IconName; title: string; body: string }[] = [
  { body: "Other devices offline too? Just wait.", icon: "wifi", title: "Check your Wi‑Fi" },
  { body: "Unplug the board and plug it back in.", icon: "plug", title: "Only the board is offline?" },
  { body: "New name, new password or new place? Reset the Wi‑Fi settings.", icon: "home", title: "Did your Wi‑Fi change?" },
];

function BoardOffline({ onResetWifi, onClose }: { onResetWifi: () => void; onClose: () => void }) {
  return (
    <View style={{ gap: 26 }}>
      <DialogHeading message="It keeps counting and reconnects by itself.">{TITLE}</DialogHeading>
      <View style={{ gap: 20 }}>
        {CHECKS.map((check) => (
          <View key={check.title} style={{ flexDirection: "row", gap: 14 }}>
            <View style={{ alignItems: "center", backgroundColor: withAlpha(theme.colors.textPrimary, 0.09), borderRadius: 20, height: 40, justifyContent: "center", width: 40 }}>
              <Icon color={theme.colors.textPrimary} name={check.icon} size={18} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: theme.colors.textPrimary, fontSize: 17, fontWeight: "600", letterSpacing: -0.3, lineHeight: 22 }}>{check.title}</Text>
              <Text style={{ color: theme.colors.textSecondary, fontSize: 15, letterSpacing: -0.1, lineHeight: 21 }}>{check.body}</Text>
            </View>
          </View>
        ))}
      </View>
      <View style={{ gap: 10 }}>
        <Button label="Reset Wi‑Fi settings" onPress={onResetWifi} tone="secondary" />
        <Button label="OK" onPress={onClose} />
      </View>
    </View>
  );
}

/** What a tap on "Offline" opens. `resetWifi` runs once the sheet is gone. */
export function showBoardOffline(resetWifi: () => void) {
  let chosen = false;
  showSheet(
    TITLE,
    (close) => (
      <BoardOffline
        onResetWifi={() => {
          chosen = true;
          close();
        }}
        onClose={close}
      />
    ),
    () => {
      if (chosen) resetWifi();
    },
  );
}
