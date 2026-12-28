import { type Href, useRouter } from "expo-router";
import { View } from "react-native";

import { supportsBoardMotion } from "@/components/board/live-board";
import { SETTINGS_PAGE_GAP, SettingsGroup, SettingsRow, SettingsSwitchRow } from "@/components/settings/device-settings-scaffold";
import { UpdateDot } from "@/components/settings/update-dot";
import { useAppUpdate } from "@/hooks/use-app-update";
import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
import { useNotificationChoices } from "@/hooks/use-notifications";
import { useStartBoardSetup } from "@/hooks/use-start-board-setup";
import { useWaitingUpdates } from "@/hooks/use-waiting-updates";
import { VERSIONS_PATH } from "@/lib/device-routes";
import { ownedBoardCount, showsAddBoard } from "@/lib/owned-boards";
import { useBoardStyle } from "@/store/board-style";

/** Everything that is not about one board. Beside a board's own settings, and behind the gear on Profile. */
export function GeneralSettings() {
  const router = useRouter();
  const { mode } = useAuth();
  const { devices, unfinishedSetup } = useDevices();
  const { choices: notifications } = useNotificationChoices();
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
