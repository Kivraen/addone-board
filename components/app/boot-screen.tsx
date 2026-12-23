import { View } from "react-native";

import { AnimatedLogoMark } from "@/components/branding/animated-logo-mark";
import { theme } from "@/constants/theme";

// Extra padding at the top of the screen so the checkmark sits roughly
// optically centered (the top-right pixel already touches y=0 inside the
// mark's own bounds, so pure vertical-center leaves the ink looking a touch
// high on tall devices).
export function BootScreen({ onRevealComplete }: { onRevealComplete?: () => void }) {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: theme.colors.bgBase,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <AnimatedLogoMark onRevealComplete={onRevealComplete} size={120} />
    </View>
  );
}
