// Who sees this board: everyone, or only the people I follow. Next to it, who
// follows the board now, and whether it plays friends' flashes.

import { useState } from "react";
import { Switch, Text, View } from "react-native";

import { useRoutedDevice } from "@/components/devices/device-route-context";
import { theme } from "@/constants/theme";
import { useBoardChoice, useBoardFlash, useBoardVisibility, useCommunityActions, useCommunityMe, useFollowers } from "@/hooks/use-community";
import { withAlpha } from "@/lib/color";
import { deviceSettingsPath } from "@/lib/device-routes";
import { BOARD_FLASH_COPY, classifyCommunityError, isShown, SHOW_BOARD_COPY } from "@/lib/community/rules";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import { Body, Button, CommunityClosedCard, CommunityScreen, ListCard, LoadingCard, Notice, ProblemCard } from "./community-ui";
import { askFirst } from "./follow-button";
import { ShowBoardCard } from "./show-board-card";

function SwitchRow(props: { title: string; body: string; disabled: boolean; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <ListCard>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 }}>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ color: theme.colors.textPrimary, fontSize: 16, fontWeight: "500" }}>{props.title}</Text>
          <Text style={{ color: theme.colors.textTertiary, fontSize: 13, lineHeight: 18 }}>{props.body}</Text>
        </View>
        <Switch
          accessibilityLabel={props.title}
          disabled={props.disabled}
          onValueChange={props.onChange}
          thumbColor={theme.colors.textPrimary}
          trackColor={{ false: withAlpha(theme.colors.textPrimary, 0.18), true: theme.colors.accentSuccess }}
          value={props.value}
        />
      </View>
    </ListCard>
  );
}

export function BoardVisibilityScreen() {
  const device = useRoutedDevice();
  const { me, isLoading: loadingMe, problem: meProblem, refetch: refetchMe } = useCommunityMe();
  const available = me?.available === true;
  const visibility = useBoardVisibility(available ? [device.id] : []);
  const { choice } = useBoardChoice(available);
  const followers = useFollowers(available);
  const boardFlash = useBoardFlash(available ? [device.id] : []);
  const { removeAllFollowers, setBoardFlash, setVisibility } = useCommunityActions();
  const [problemText, setProblemText] = useState<string | null>(null);

  const info = visibility.byDeviceId[device.id];
  const shown = isShown(info?.visibility);
  const boardId = info?.boardId ?? null;
  const flash = boardFlash.byDeviceId[device.id];
  const followerCount = new Set(followers.followers.filter((entry) => entry.boardId === boardId).map((entry) => entry.followerUserId)).size;
  const problem = meProblem ?? visibility.problem;

  async function run(action: () => Promise<unknown>) {
    setProblemText(null);
    try {
      await action();
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      setProblemText(classifyCommunityError(error).title);
    }
  }

  return (
    <CommunityScreen fallbackHref={deviceSettingsPath(device.id)} title="Who sees it">
      {loadingMe || visibility.isLoading ? (
        <LoadingCard label="Loading…" />
      ) : problem ? (
        <ProblemCard
          onRetry={() => {
            void refetchMe();
            void visibility.refetch();
          }}
          problem={problem}
        />
      ) : !me?.available ? (
        <CommunityClosedCard />
      ) : (
        <>
          <Body>{device.name}</Body>
          {me.status === "suspended" ? (
            <Notice text="Showing your boards is paused, so this board stays hidden." tone="info" />
          ) : !me.joined && choice ? (
            // The first "show" may need a name, so it is asked the same way as on People.
            <ShowBoardCard choice={choice} inBoardSettings />
          ) : (
            <SwitchRow
              body={shown ? SHOW_BOARD_COPY.shown : SHOW_BOARD_COPY.hidden}
              disabled={setVisibility.isPending || !me.joined}
              onChange={(value) => void run(() => setVisibility.mutateAsync({ deviceId: device.id, visibility: value ? "public" : "private" }))}
              title={SHOW_BOARD_COPY.title}
              value={setVisibility.isPending ? setVisibility.variables?.visibility === "public" : shown}
            />
          )}

          {problemText ? <Notice text={problemText} tone="error" /> : null}

          {followerCount > 0 ? (
            <ListCard>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12 }}>
                <Text style={{ flex: 1, color: theme.colors.textSecondary, fontSize: 14, lineHeight: 19 }}>
                  {followerCount === 1 ? "1 person follows this board." : `${followerCount} people follow this board.`}
                </Text>
                <Button
                  compact
                  label="Remove all"
                  loading={removeAllFollowers.isPending}
                  onPress={() =>
                    void askFirst({
                      title: "Remove all followers?",
                      body: "They stop following this board. People you follow can still see it, and so can everyone if it is shown to everyone.",
                      confirm: "Remove all",
                      destructive: true,
                    }).then((yes) => (yes ? run(() => removeAllFollowers.mutateAsync(device.id)) : undefined))
                  }
                  tone="destructive"
                />
              </View>
            </ListCard>
          ) : null}

          {typeof flash === "boolean" && boardId ? (
            <SwitchRow
              body={BOARD_FLASH_COPY.body}
              disabled={setBoardFlash.isPending}
              onChange={(enabled) => void run(() => setBoardFlash.mutateAsync({ boardId, enabled }))}
              title={BOARD_FLASH_COPY.title}
              value={flash}
            />
          ) : null}
        </>
      )}
    </CommunityScreen>
  );
}
