import { View } from "react-native";

import { Shows } from "@/components/ui/shows";
import { theme } from "@/constants/theme";
import { useMyNudgeColor } from "@/hooks/use-my-color";
import { stoppedColor } from "@/lib/nudge-picture";
import type { NudgeLook } from "@/lib/nudges";

/** The light, and the two of its trail: each in shares of the light. The one that flies to a board is the same. */
export const NUDGE_PARTS = [
  { opacity: 1, side: 1 },
  { opacity: 0.6, side: 0.54 },
  { opacity: 0.3, side: 0.42 },
];
/** Between two of them, in shares of the light. */
const GAP = 0.19;
const WIDTH = NUDGE_PARTS.reduce((sum, { side }) => sum + side, 2 * GAP);
/** How far the middle of each is from the middle of the symbol. */
export const NUDGE_OFFSETS = NUDGE_PARTS.map(({ side }, index) => NUDGE_PARTS.slice(0, index).reduce((sum, before) => sum + before.side + GAP, side / 2) - WIDTH / 2);
const lightOf = (size: number) => size * 0.52;

/** The symbol of a nudge, in my color or in that of whoever sent it: a light that slides into its place, with its trail. It stands still: only the light on the board pulses. */
export function NudgeSymbol({ color: theirs, isOff, size = 18 }: { color?: string; /** Can't be used yet: no color. */ isOff?: boolean; size?: number }) {
  const mine = useMyNudgeColor();
  const color = isOff ? theme.colors.textSecondary : (theirs ?? mine);
  const light = lightOf(size);
  return (
    <View aria-hidden style={{ height: size * 1.12, flexDirection: "row", alignItems: "center", gap: light * GAP }}>
      {NUDGE_PARTS.map(({ opacity, side }) => (
        <View key={side} style={{ width: light * side, height: light * side, borderRadius: light * side * 0.24, borderCurve: "continuous", backgroundColor: color, opacity }} />
      ))}
    </View>
  );
}

/** Both stand in a box this large, so nothing moves when one takes the place of the other. */
const BOX = 20;
const SIZE = BOX - 2;
const CENTRED = { position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" } as const;
/** The light in the button, in points. */
export const NUDGE_LIGHT = lightOf(SIZE);

/** The nudge in its button: always the same symbol. Gray: do yours first. Very dim: used, in exactly the color that stays on the picture of their board. It never moves; what is under way shows on the picture of their board. */
export function NudgeStateSymbol({ look }: { look: NudgeLook }) {
  const color = stoppedColor(useMyNudgeColor());
  return (
    <View aria-hidden style={{ width: BOX, height: BOX, alignItems: "center", justifyContent: "center" }}>
      {/* The one goes out as the other comes. */}
      <Shows on={look === "first"} style={CENTRED}>
        <NudgeSymbol isOff size={SIZE} />
      </Shows>
      <Shows on={look === "ready"} style={CENTRED}>
        <NudgeSymbol size={SIZE} />
      </Shows>
      <Shows on={look !== "first" && look !== "ready"} style={CENTRED}>
        <NudgeSymbol color={color} size={SIZE} />
      </Shows>
    </View>
  );
}
