import { View } from "react-native";

import {
  SetupError,
  SetupInlineButton,
  SetupPasswordField,
  SetupSelectionField,
  SetupStageLayout,
  SetupStageScene,
  SetupStageSwap,
  SetupStepHeader,
  SetupTextField,
  SetupWifiScanState,
} from "@/components/setup/setup-flow";
import type { useSetupFlowController } from "@/hooks/use-setup-flow-controller";

/** Which Wi-Fi the board should use. The same in setup and in Wi-Fi recovery. */
export function HomeWifiStep({ controller, disableEnter, scanning }: { controller: ReturnType<typeof useSetupFlowController>; disableEnter: boolean; scanning: boolean }) {
  const typed = controller.manualWifiEntry || controller.networks.length === 0;
  const busy = controller.isSubmittingProvisioning;
  return (
    <SetupStageScene disableEnter={disableEnter} sceneKey="home_wifi">
      <SetupStageLayout>
        <SetupStepHeader subtitle="Choose the Wi‑Fi network your board should use." title="Choose Wi‑Fi" />
        <SetupStageSwap gap={14} swapKey={scanning ? "loading" : typed ? "manual" : "picker"}>
          {scanning ? (
            <SetupWifiScanState />
          ) : (
            <>
              {typed ? (
                <SetupTextField disabled={busy} onChangeText={controller.setWifiSsid} placeholder="Wi‑Fi name" value={controller.draft.wifiSsid} />
              ) : (
                <SetupSelectionField disabled={busy} onPress={controller.openNetworkPicker} placeholder="Choose Wi‑Fi" value={controller.draft.wifiSsid.trim()} />
              )}
              <SetupPasswordField
                disabled={busy || !controller.draft.wifiSsid.trim()}
                onChangeText={controller.setWifiPassword}
                onToggleReveal={() => controller.setShowWifiPassword(!controller.showWifiPassword)}
                revealed={controller.showWifiPassword}
                value={controller.draft.wifiPassword}
              />
              {controller.failureState?.retryable ? <SetupError>{controller.failureState.message}</SetupError> : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, paddingTop: 4 }}>
                <SetupInlineButton
                  disabled={busy || controller.isScanningNetworks}
                  label={controller.isScanningNetworks ? "Scanning…" : "Scan again"}
                  onPress={() => void controller.rescanNetworks()}
                />
                {controller.manualWifiEntry && controller.networks.length > 0 ? (
                  <SetupInlineButton disabled={busy} label="Choose from list" onPress={() => controller.setPickerVisible(true)} />
                ) : !controller.manualWifiEntry ? (
                  <SetupInlineButton disabled={busy} label="Type the name" onPress={controller.enableManualWifiEntry} />
                ) : null}
              </View>
            </>
          )}
        </SetupStageSwap>
      </SetupStageLayout>
    </SetupStageScene>
  );
}
