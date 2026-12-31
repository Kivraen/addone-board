// Who sees this board, or this habit without one: everyone, or only the people I follow. Next to it, who
// follows the board now, and whether it plays friends' flashes.

import { useState } from "react";

import { useRoutedDevice } from "@/components/devices/device-route-context";
import { useBoardChoice, useBoardFlash, useBoardVisibility, useCommunityActions, useCommunityMe, useFollowers } from "@/hooks/use-community";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { deviceSettingsPath } from "@/lib/device-routes";
import { BOARD_FLASH_COPY, classifyCommunityError, isShown, SHOW_BOARD_COPY, SHOW_HABIT_COPY, whoSeesTitle } from "@/lib/community/rules";
import { askFirst } from "@/lib/dialog";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import { OwnBoard } from "@/components/board/own-board";
import { Body, Button, CommunityClosedCard, CommunityScreen, Notice, ProblemCard, SwitchRow } from "./community-ui";
import { ShowBoardQuestion } from "./show-board-card";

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

  const thing = device.inApp ? "habit" : "board";
  const copy = device.inApp ? SHOW_HABIT_COPY : SHOW_BOARD_COPY;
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
    <CommunityScreen
      board={me?.available ? <OwnBoard device={device} /> : undefined}
      boardOnPhone={false}
      fallbackHref={deviceSettingsPath(device.id)}
      loading={(loadingMe || visibility.isLoading) && "Loading…"}
      title={whoSeesTitle(device)}
    >
      {problem ? (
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
            <Notice text={`Showing your boards is paused, so this ${thing} stays hidden.`} tone="info" />
          ) : choice && (!me.joined || (!device.inApp && !choice.answered && !shown)) ? (
            // The first "show" may need a name, so it is asked the same way as on People. Also of someone
            // who has shown only a habit so far: with a switch here, People would ask once more.
            <ShowBoardQuestion choice={choice} settingsOf={device} />
          ) : (
            <SwitchRow
              body={shown ? copy.shown : copy.hidden}
              disabled={setVisibility.isPending || !me.joined}
              onChange={(value) => void run(() => setVisibility.mutateAsync({ deviceId: device.id, visibility: value ? "public" : "private" }))}
              title={copy.title}
              value={setVisibility.isPending ? setVisibility.variables?.visibility === "public" : shown}
            />
          )}

          {problemText ? <Notice text={problemText} tone="error" /> : null}

          {followerCount > 0 ? (
            <SettingsGroup>
              <SettingsRow
                title={followerCount === 1 ? "1 follower" : `${followerCount} followers`}
                trailing={
                  <Button
                    compact
                    label="Remove all"
                    loading={removeAllFollowers.isPending}
                    onPress={() =>
                      void askFirst({
                        title: "Remove all followers?",
                        body: `They stop following this ${thing}. People you follow can still see it, and so can everyone if it is shown to everyone.`,
                        confirm: "Remove all",
                        destructive: true,
                      }).then((yes) => (yes ? run(() => removeAllFollowers.mutateAsync(device.id)) : undefined))
                    }
                    tone="destructive"
                  />
                }
              />
            </SettingsGroup>
          ) : null}

          {typeof flash === "boolean" && boardId && !device.inApp ? (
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
