import { type Href, useRouter } from "expo-router";
import { View } from "react-native";

import { supportsBoardMotion } from "@/components/board/live-board";
import { SETTINGS_PAGE_GAP, SettingsGroup, SettingsRow, SettingsSwitchRow } from "@/components/settings/device-settings-scaffold";
import { UpdateDot } from "@/components/settings/update-dot";
import { useAppUpdate } from "@/hooks/use-app-update";
import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
import { useNotificationChoices } from "@/hooks/use-notifications";
import { useNudges } from "@/hooks/use-nudges";
import { useStartBoardSetup } from "@/hooks/use-start-board-setup";
import { useWaitingUpdates } from "@/hooks/use-waiting-updates";
import { VERSIONS_PATH } from "@/lib/device-routes";
import { hush, NOT_SAVED, sayProblem } from "@/lib/said";
import { ownedBoardCount, showsAddBoard } from "@/lib/owned-boards";
import { useBoardStyle } from "@/store/board-style";

/** Everything that is not about one board. Beside a board's own settings, and behind the gear on Profile. */
export function GeneralSettings() {
  const router = useRouter();
  const { mode } = useAuth();
  const { devices, unfinishedSetup } = useDevices();
  const { choices: notifications } = useNotificationChoices();
  const { allow, hideWords, nudges } = useNudges();
  const startBoardSetup = useStartBoardSetup();
  const app = useAppUpdate();
  const updates = useWaitingUpdates();
  const style = useBoardStyle();
  const boards = ownedBoardCount(devices);
  const canAdd = Boolean(unfinishedSetup) || showsAddBoard(boards);

  return (
    <View style={{ gap: SETTINGS_PAGE_GAP }}>
      {devices.length > 1 || canAdd ? (
        <SettingsGroup title="Boards">
          {devices.length > 1 ? <SettingsRow onPress={() => router.push("/boards" as Href)} title="Your boards" value={String(devices.length)} /> : null}
          {canAdd ? <SettingsRow onPress={() => void startBoardSetup()} title={unfinishedSetup ? "Finish board setup" : boards > 0 ? "Add another board" : "Add a board"} /> : null}
        </SettingsGroup>
      ) : null}

      {notifications?.available || mode === "cloud" ? (
        <SettingsGroup title="Messages">
          {notifications?.available ? <SettingsRow onPress={() => router.push("/notifications" as Href)} title="Notifications" /> : null}
          {mode === "cloud" ? <SettingsRow onPress={() => router.push("/email-preferences" as Href)} title="Emails" /> : null}
        </SettingsGroup>
      ) : null}

      {nudges.available ? (
        <SettingsGroup title="People">
          <SettingsSwitchRow
            detail="While today is open, people you follow who follow you back can send a message, and today’s light blinks on your board. Never once your week is complete."
            onChange={(allowed) => {
              hush("nudge me");
              void allow(allowed).catch(() => sayProblem("nudge me", NOT_SAVED));
            }}
            said="nudge me"
            title="Let friends nudge me"
            value={nudges.allowed}
          />
          {nudges.hidesWords !== undefined ? (
            <SettingsSwitchRow
              detail="Messages with offensive words are hidden until you tap Show. Your friends aren’t told."
              onChange={(hidden) => {
                hush("hide words");
                void hideWords(hidden).catch(() => sayProblem("hide words", NOT_SAVED));
              }}
              said="hide words"
              title="Hide offensive words"
              value={nudges.hidesWords}
            />
          ) : null}
        </SettingsGroup>
      ) : null}

      {supportsBoardMotion ? (
        <SettingsGroup title="On this iPhone">
          <SettingsSwitchRow detail="Tilt the phone to look around the board on Home." onChange={style.setTilt} title="Tilt effect" value={style.tilt} />
        </SettingsGroup>
      ) : null}

      <SettingsGroup title="AddOne">
        <SettingsRow onPress={() => router.push("/support")} title="Support" />
        <SettingsRow
          leading={updates ? <UpdateDot /> : undefined}
          onPress={() => router.push(VERSIONS_PATH)}
          title="Versions"
          value={updates ? (updates === 1 ? "1 update" : `${updates} updates`) : `App ${app.installed}`}
        />
      </SettingsGroup>

      <SettingsGroup title="Legal">
        <SettingsRow onPress={() => router.push("/privacy")} title="Privacy policy" />
        <SettingsRow onPress={() => router.push("/terms")} title="Terms of use" />
        <SettingsRow onPress={() => router.push("/licenses" as Href)} title="Licenses" />
      </SettingsGroup>
    </View>
  );
}
