import { useRouter } from "expo-router";

import { CommunityScreen } from "@/components/community/community-ui";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { UpdateDot } from "@/components/settings/update-dot";
import { useAppUpdate } from "@/hooks/use-app-update";
import { useDevices } from "@/hooks/use-devices";
import { useFirmwareView } from "@/hooks/use-firmware-view";
import { appUpdateText } from "@/lib/app-version";
import { deviceFirmwarePath } from "@/lib/device-routes";
import { openAppStore } from "@/lib/open-app-store";
import { boardLabels } from "@/lib/owned-boards";
import type { AddOneDevice } from "@/types/addone";

function BoardVersionRow({ board, label }: { board: AddOneDevice; label: string }) {
  const router = useRouter();
  const { view } = useFirmwareView(board);
  return (
    <SettingsRow
      detail={board.isLive || view.phase === "updating" ? view.short : `${view.short} · Offline`}
      holdsName
      leading={view.phase === "ready" ? <UpdateDot /> : undefined}
      onPress={() => router.push(deviceFirmwarePath(board.id))}
      title={label}
      value={view.installed}
    />
  );
}

export default function VersionsRoute() {
  const app = useAppUpdate();
  const { devices } = useDevices();
  const labels = boardLabels(devices);
  const boards = devices.filter((device) => !device.inApp);

  return (
    <CommunityScreen fallbackHref="/settings" title="Versions">
      <SettingsGroup title="App">
        <SettingsRow
          detail={appUpdateText(app.state, app.latest) ?? undefined}
          leading={app.state === "ready" ? <UpdateDot /> : undefined}
          onPress={app.state === "ready" ? openAppStore : undefined}
          title="AddOne"
          value={app.installed}
        />
      </SettingsGroup>
      {boards.length ? (
        <SettingsGroup footer="The app and the firmware on a board are updated separately, so their numbers can differ." title={boards.length > 1 ? "Firmware on your boards" : "Firmware on your board"}>
          {boards.map((board) => (
            <BoardVersionRow board={board} key={board.id} label={labels[board.id] ?? board.name} />
          ))}
        </SettingsGroup>
      ) : null}
    </CommunityScreen>
  );
}
