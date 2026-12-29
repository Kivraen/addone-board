import { type ComponentProps, useRef, useState } from "react";
import { View, type ViewInstance } from "react-native";

import { SURFACE, Word } from "@/components/cheers/cheer-button";
import { useCheerStage } from "@/components/cheers/cheer-flight";
import { Press } from "@/components/ui/press";
import { Shows } from "@/components/ui/shows";
import { theme } from "@/constants/theme";
import { useMyNudgeColor } from "@/hooks/use-my-color";
import { tellOfNudge } from "@/hooks/use-nudge-told";
import { useNudges } from "@/hooks/use-nudges";
import { announce } from "@/lib/announce";
import { withAlpha } from "@/lib/color";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { stoppedColor } from "@/lib/nudge-picture";
import { NUDGE_NOTES, nudgeLook, type NudgeLook, nudgeTold, type OpenNudge, sentNudge } from "@/lib/nudges";

import { openNudgeSheet } from "./nudge-sheet";
import { NudgeStateSymbol } from "./nudge-symbol";

const HEIGHT = 40;
/** After the sheet: the light has just left the button. */
const LEFT_MS = 180;
const WORDS: Record<NudgeLook, string> = { first: "Nudged", going: "Nudged", lit: "Blinking", ready: "Nudged", seen: "Seen", sent: "Nudged", waiting: "Waiting" };

/**
 * In the place of the Cheer button, as long as their today is missing, and always as large. Once I did mine, a tap
 * asks for the message. Once it is sent, its light is on their board, and the button stands in its very dim
 * color with a line around it, the same until tomorrow. It never moves: only the light on the picture of their board does,
 * and goes over into that same color once a press stopped it.
 * What a tap can't do now, the line under the board says for a moment. With the check-in it turns into Cheer.
 */
export function NudgeButton({ boardId, habit, icon, name, onWrite, to }: { boardId: string | null | undefined; habit?: string; icon?: boolean; name: string; /** A sheet that shows the message itself. */ onWrite?: () => void; /** Null: they can't be nudged any more today. */ to: OpenNudge | null }) {
  const { canNudge, nudges } = useNudges();
  const stage = useCheerStage();
  const color = useMyNudgeColor();
  const symbol = useRef<ViewInstance>(null);
  const sent = sentNudge(nudges, boardId);
  // As it was until the light leaves it.
  const [holds, setHolds] = useState(false);
  const look = sent && holds ? "ready" : nudgeLook(sent, canNudge);
  const whom = habit ? `${name}, ${habit}` : name;

  function press() {
    if (sent || look !== "ready") {
      triggerNavigationHaptic();
      announce(nudgeTold(sent));
      if (boardId) tellOfNudge(boardId);
    } else if (!to) return;
    else if (onWrite) onWrite();
    else {
      setHolds(stage !== null);
      openNudgeSheet(to, (isSent) => {
        if (!isSent) return setHolds(false);
        stage?.launch(symbol, "nudge");
        setTimeout(() => setHolds(false), LEFT_MS);
      });
    }
  }

  const surfaces: { on: boolean; style: ComponentProps<typeof View>["style"] }[] = [
    { on: look === "ready", style: { backgroundColor: withAlpha(theme.colors.textPrimary, 0.1) } },
    { on: look === "first", style: { backgroundColor: withAlpha(theme.colors.textPrimary, 0.05) } },
    // Used: only a line around it.
    { on: sent !== undefined && look !== "ready", style: { borderWidth: 1.5, borderColor: stoppedColor(color) } },
  ];
  return (
    <Press
      accessibilityHint={look === "ready" ? "Opens your message" : look === "first" ? "Do yours first" : undefined}
      accessibilityLabel={sent ? `You nudged ${whom}. ${NUDGE_NOTES[nudgeLook(sent, canNudge)]}` : `Nudge, ${whom}`}
      accessibilityRole="button"
      feedback="push"
      hitSlop={4}
      onPress={press}
      // The symbol is in the middle of a round button.
      style={{ minHeight: HEIGHT, minWidth: HEIGHT, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: icon ? 10 : 12, paddingRight: icon ? 0 : 15 }}
    >
      {surfaces.map(({ on, style }, index) => (
        <Shows key={index} on={on} style={[SURFACE, style]} />
      ))}
      <Shows off={0.55} on={look !== "first"}>
        <View collapsable={false} ref={symbol}>
          <NudgeStateSymbol look={look} />
        </View>
      </Shows>
      {icon ? null : <Word after={WORDS[look]} before="Nudge" on={sent !== undefined} style={{ fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.25 }} />}
    </Press>
  );
}
