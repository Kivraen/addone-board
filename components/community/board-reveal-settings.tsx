// Whether a followed board shows on mine, and how: the switch, and while it is
// on its animation, speed and time. On the person's page and on the board's own.

import { useRouter, type Href } from "expo-router";
import { View } from "react-native";

import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Fold } from "@/components/ui/fold";
import { revealPlace, useBoardReveal } from "@/hooks/use-board-reveal";
import {
  CELEBRATION_DWELL_OPTIONS,
  CELEBRATION_TRANSITION_SPEED_OPTIONS,
  getCelebrationTransitionOption,
  getCelebrationTransitionSpeedOption,
} from "@/lib/celebration-transitions";
import { showMenu } from "@/lib/dialog";
import { triggerNavigationHaptic } from "@/lib/haptics";
import type { SharedBoard } from "@/types/addone";

import { SwitchRow } from "./community-ui";

export function BoardRevealSettings({ body, board, label, title }: { body?: string; board: SharedBoard; /** For a screen reader: which board. */ label?: string; title: string }) {
  const router = useRouter();
  const { isSaving, save } = useBoardReveal();
  return (
    <View style={{ gap: 16 }}>
      <SwitchRow accessibilityLabel={label} body={body} disabled={isSaving} onChange={(enabled) => void save(board, { enabled })} said={revealPlace(board, "enabled")} title={title} value={board.celebrationEnabled} />
      <Fold gap={16}>
        {board.celebrationEnabled ? (
          <SettingsGroup>
            <SettingsRow
              onPress={() => {
                triggerNavigationHaptic();
                router.push(`/friends-board/animation/${board.viewerMembershipId}` as Href);
              }}
              title="Animation"
              value={getCelebrationTransitionOption(board.celebrationTransition).label}
            />
            <SettingsRow
              onPress={() =>
                showMenu(
                  "Speed",
                  CELEBRATION_TRANSITION_SPEED_OPTIONS.map((option) => ({
                    label: option.label,
                    onPress: () => {
                      if (option.id !== board.celebrationTransitionSpeed) void save(board, { transitionSpeed: option.id });
                    },
                  })),
                )
              }
              said={revealPlace(board, "transitionSpeed")}
              title="Speed"
              value={getCelebrationTransitionSpeedOption(board.celebrationTransitionSpeed).label}
            />
            <SettingsRow
              onPress={() =>
                showMenu(
                  "How long it stays",
                  CELEBRATION_DWELL_OPTIONS.map((option) => ({
                    label: option.label,
                    onPress: () => {
                      if (option.seconds !== board.celebrationDwellSeconds) void save(board, { dwellSeconds: option.seconds });
                    },
                  })),
                )
              }
              said={revealPlace(board, "dwellSeconds")}
              title="How long it stays"
              value={`${board.celebrationDwellSeconds}s`}
            />
          </SettingsGroup>
        ) : null}
      </Fold>
    </View>
  );
}
