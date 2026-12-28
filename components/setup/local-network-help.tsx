import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { SetupBodyText } from "@/components/setup/setup-flow";

/** The page notices the board's Wi-Fi within about two seconds. */
const SHOW_AFTER_MS = 8_000;

/**
 * iOS asks once whether AddOne may reach devices nearby. After a "Don't Allow" the board never answers, and iOS
 * tells the app nothing: the page would wait forever. So once the person is back from Settings (or from iOS's
 * own question) and the page still waits, it says where that is turned on.
 */
export function LocalNetworkHelp() {
  const [isShown, setIsShown] = useState(false);

  useEffect(() => {
    if (process.env.EXPO_OS !== "ios") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const subscription = AppState.addEventListener("change", (state) => {
      clearTimeout(timer);
      if (state === "active") timer = setTimeout(() => setIsShown(true), SHOW_AFTER_MS);
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);

  return isShown ? (
    <SetupBodyText>
      Joined it, and nothing happens? Open Settings &gt; Privacy &amp; Security &gt; Local Network and turn on AddOne. Then come back here.
    </SetupBodyText>
  ) : null;
}
