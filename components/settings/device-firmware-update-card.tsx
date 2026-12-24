import { Text, View } from "react-native";

import {
  SETTINGS_HEADER_GAP,
  SettingsFieldLabel,
  SettingsNote,
  SettingsRow,
} from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { plainProblem } from "@/lib/device-command-messages";
import { showDialog } from "@/lib/dialog";
import { showProblem } from "@/lib/problem-dialog";
import { theme } from "@/constants/theme";
import { useAccent } from "@/hooks/use-accent";
import { useDeviceFirmwareUpdate, isFirmwareUpdateRunning } from "@/hooks/use-device-firmware-update";
import { withAlpha } from "@/lib/color";
import { isDevicePendingRemoval } from "@/lib/device-removal";
import { isDeviceRecovering, needsDeviceRecovery } from "@/lib/device-recovery";
import {
  AddOneDevice,
  DeviceFirmwareOtaState,
  DeviceFirmwareProofScenario,
  DeviceFirmwareUpdateSummary,
} from "@/types/addone";

const FIRMWARE_PROGRESS_STAGES = [
  "Queued",
  "Download",
  "Verify",
  "Stage",
  "Restart",
  "Safety check",
];
const REBOOTING_RECONNECT_GRACE_MS = 20_000;

function ageMsSince(timestamp: string | null | undefined) {
  if (!timestamp) {
    return null;
  }

  const parsed = new Date(timestamp).getTime();
  if (Number.isNaN(parsed)) {
    return null;
  }

  return Date.now() - parsed;
}

function isWaitingForBoardReconnect(summary: DeviceFirmwareUpdateSummary | null) {
  if (summary?.currentState !== "rebooting") {
    return false;
  }

  const ageMs = ageMsSince(summary.lastReportedAt);
  return ageMs != null && ageMs >= REBOOTING_RECONNECT_GRACE_MS;
}

function isFailureState(state: DeviceFirmwareOtaState | null) {
  return state === "failed_download" || state === "failed_verify" || state === "failed_stage" || state === "failed_boot" || state === "rolled_back" || state === "recovery_needed" || state === "blocked";
}

function isRetryingDownload(summary: DeviceFirmwareUpdateSummary | null) {
  return summary?.currentState === "downloading" && (!!summary.lastFailureCode || !!summary.lastFailureDetail);
}

function isUnsupportedCommandKindFailure(summary: DeviceFirmwareUpdateSummary | null) {
  return (
    summary?.lastFailureCode === "command_rejected" &&
    /unsupported command kind/i.test(summary.lastFailureDetail ?? "")
  );
}

function actionLockReason(device: AddOneDevice) {
  if (isDevicePendingRemoval(device)) {
    return "Boards leaving the account cannot start firmware updates.";
  }

  if (needsDeviceRecovery(device)) {
    return "Reconnect this board before you start a firmware update.";
  }

  if (isDeviceRecovering(device)) {
    return "Wait for recovery to finish before you start a firmware update.";
  }

  if (!device.isLive) {
    return "Bring the board back online before you start a firmware update.";
  }

  return null;
}

function stateHeadline(state: DeviceFirmwareOtaState | null) {
  switch (state) {
    case "requested":
      return "Update requested";
    case "downloading":
      return "Downloading update";
    case "downloaded":
      return "Download complete";
    case "verifying":
      return "Checking update";
    case "staged":
      return "Ready to restart";
    case "rebooting":
      return "Restarting board";
    case "pending_confirm":
      return "Final safety check";
    case "succeeded":
      return "Update complete";
    case "failed_download":
      return "Download stalled";
    case "failed_verify":
      return "Verification failed";
    case "failed_stage":
      return "Staging failed";
    case "failed_boot":
      return "Restart failed";
    case "rolled_back":
      return "Update rolled back";
    case "recovery_needed":
      return "Recovery needed";
    case "blocked":
      return "Update blocked";
    default:
      return null;
  }
}

function firmwareProgressStageIndex(state: DeviceFirmwareOtaState | null) {
  switch (state) {
    case "requested":
      return 0;
    case "downloading":
    case "downloaded":
    case "failed_download":
      return 1;
    case "verifying":
    case "failed_verify":
      return 2;
    case "staged":
    case "failed_stage":
      return 3;
    case "rebooting":
    case "failed_boot":
    case "rolled_back":
    case "recovery_needed":
    case "blocked":
      return 4;
    case "pending_confirm":
    case "succeeded":
      return 5;
    default:
      return -1;
  }
}

function firmwareProgressFillRatio(state: DeviceFirmwareOtaState | null) {
  const stageIndex = firmwareProgressStageIndex(state);
  if (stageIndex < 0) {
    return 0;
  }

  if (state === "succeeded") {
    return 1;
  }

  if (isFailureState(state)) {
    return (stageIndex + 1) / FIRMWARE_PROGRESS_STAGES.length;
  }

  return (stageIndex + 0.5) / FIRMWARE_PROGRESS_STAGES.length;
}

function firmwareProgressCaption(state: DeviceFirmwareOtaState | null) {
  const stageIndex = firmwareProgressStageIndex(state);
  if (stageIndex < 0) {
    return null;
  }

  if (state === "succeeded") {
    return `Step ${FIRMWARE_PROGRESS_STAGES.length} of ${FIRMWARE_PROGRESS_STAGES.length}`;
  }

  if (isFailureState(state)) {
    return `Stopped at step ${stageIndex + 1} of ${FIRMWARE_PROGRESS_STAGES.length}`;
  }

  return `Step ${stageIndex + 1} of ${FIRMWARE_PROGRESS_STAGES.length}`;
}

function FirmwareProgress({ state }: { state: DeviceFirmwareOtaState }) {
  const accent = useAccent();
  const stageIndex = firmwareProgressStageIndex(state);
  if (stageIndex < 0) {
    return null;
  }

  const fillRatio = firmwareProgressFillRatio(state);
  const caption = firmwareProgressCaption(state);
  const accentColor = isFailureState(state)
    ? theme.colors.statusErrorMuted
    : accent;

  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 6 }}>
        <View
          style={{
            height: 6,
            overflow: "hidden",
            borderRadius: theme.radius.full,
            backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
          }}
        >
          <View
            style={{
              width: `${Math.max(fillRatio * 100, 8)}%`,
              height: "100%",
              borderRadius: theme.radius.full,
              backgroundColor: accentColor,
            }}
          />
        </View>
        {caption ? (
          <Text
            style={{
              color: isFailureState(state) ? theme.colors.statusErrorMuted : theme.colors.textSecondary,
              fontFamily: theme.typography.label.fontFamily,
              fontSize: theme.typography.label.fontSize,
              lineHeight: theme.typography.label.lineHeight,
            }}
          >
            {caption}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function pillState(summary: DeviceFirmwareUpdateSummary | null, hasError: boolean, isLoading: boolean) {
  if (hasError) {
    return { label: "Status issue", tone: "error" as const };
  }

  if (isLoading || !summary) {
    return { label: "Checking", tone: "default" as const };
  }

  if (summary.currentState === "rebooting") {
    return {
      label: isWaitingForBoardReconnect(summary) ? "Waiting for board" : "Restarting",
      tone: "warning" as const,
    };
  }

  if (summary.currentState === "pending_confirm") {
    return { label: "Checking result", tone: "warning" as const };
  }

  if (isFailureState(summary.currentState)) {
    return { label: "Needs attention", tone: "error" as const };
  }

  if (isFirmwareUpdateRunning(summary.currentState)) {
    return { label: "Updating", tone: "warning" as const };
  }

  if (summary.updateAvailable) {
    return { label: "Update ready", tone: "warning" as const };
  }

  if (summary.currentState === "succeeded") {
    return { label: "Updated", tone: "success" as const };
  }

  if (summary.availableRelease && summary.availabilityReason === "not_in_rollout") {
    return { label: "No update yet", tone: "default" as const };
  }

  if (
    summary.availableRelease &&
    (summary.availabilityReason === "minimum_version_not_met" ||
      summary.availabilityReason === "minimum_app_version_not_met" ||
      summary.availabilityReason === "minimum_app_version_unknown" ||
      summary.availabilityReason === "partition_layout_unknown")
  ) {
    return { label: "Not ready", tone: "default" as const };
  }

  return { label: "Up to date", tone: "default" as const };
}

function statusCopy(
  summary: DeviceFirmwareUpdateSummary | null,
  device: AddOneDevice,
  isLoading: boolean,
  errorMessage: string | null,
) {
  const lockedReason = actionLockReason(device);

  if (errorMessage) {
    return {
      actionLabel: null,
      body: errorMessage,
      headline: "Couldn’t check for updates",
      tone: "error" as const,
    };
  }

  if (isLoading || !summary) {
    return {
      actionLabel: null,
      body: "Checking the current firmware state for this board.",
      headline: "Checking firmware",
      tone: "default" as const,
    };
  }

  const availableVersion = summary.availableRelease?.firmwareVersion ?? null;
  const retryingDownload = isRetryingDownload(summary);
  const waitingForBoardReconnect = isWaitingForBoardReconnect(summary);
  const currentStateHeadline = retryingDownload
    ? "Retrying download"
    : summary.currentState === "rebooting" && waitingForBoardReconnect
      ? "Waiting for board"
      : summary.currentState === "pending_confirm"
        ? "Checking result"
        : stateHeadline(summary.currentState);
  if (currentStateHeadline && isFirmwareUpdateRunning(summary.currentState)) {
    const body =
      summary.currentState === "requested"
        ? availableVersion
          ? `${availableVersion} is queued for this board. Keep it on Wi‑Fi and power while it begins the update.`
          : "The update is queued for this board. Keep it on Wi‑Fi and power while it begins."
        : retryingDownload
          ? summary.lastFailureDetail ??
            (availableVersion
              ? `${availableVersion} hit a temporary download issue. AddOne is retrying automatically while the board stays on Wi‑Fi and power.`
              : "The download hit a temporary issue. AddOne is retrying automatically while the board stays on Wi‑Fi and power.")
        : summary.currentState === "rebooting"
          ? waitingForBoardReconnect
            ? !device.isLive
              ? "The board already restarted and is offline right now. AddOne has not heard back yet, so the update result is not confirmed."
              : "The board already restarted. AddOne is waiting for it to check back in before it can confirm the result."
            : availableVersion
              ? `${availableVersion} is restarting on the board now. Keep it powered and give it a moment to come back on Wi‑Fi.`
              : "The board is restarting now. Keep it powered and give it a moment to come back on Wi‑Fi."
        : summary.currentState === "pending_confirm"
          ? availableVersion
            ? `${availableVersion} is back on the board. AddOne is running the final safety check before it marks the update complete.`
            : "The board is back on the new firmware. AddOne is running the final safety check before it marks the update complete."
        : availableVersion
          ? `${availableVersion} is in progress. Keep the board on Wi‑Fi and power while it finishes.`
          : "Keep the board on Wi‑Fi and power while the update finishes.";

    return {
      actionLabel: null,
      body,
      headline: currentStateHeadline,
      tone: "default" as const,
    };
  }

  if (isFailureState(summary.currentState)) {
    if (isUnsupportedCommandKindFailure(summary)) {
      return {
        actionLabel: null,
        body: "This board can’t update over Wi‑Fi yet. Update it once over USB.",
        headline: "Update over USB",
        tone: "error" as const,
      };
    }

    return {
      actionLabel: summary.updateAvailable && summary.canRequestUpdate && !lockedReason ? "Try again" : null,
      body:
        summary.lastFailureDetail ??
        (availableVersion
          ? `${availableVersion} did not finish installing. Reconnect the board, then try again.`
          : "The last firmware attempt did not finish cleanly."),
      headline: currentStateHeadline ?? "Update needs attention",
      tone: "error" as const,
    };
  }

  if (summary.updateAvailable && availableVersion) {
    return {
      actionLabel: summary.canRequestUpdate && !lockedReason ? "Install update" : null,
      body: lockedReason ?? `${availableVersion} is ready to install. Keep the board plugged in and on Wi‑Fi.`,
      headline: `${availableVersion} is ready`,
      tone: "default" as const,
    };
  }

  if (summary.currentState === "succeeded") {
    return {
      actionLabel: null,
      body: `${summary.currentFirmwareVersion} finished the final safety check and is now the active firmware on this board.`,
      headline: currentStateHeadline ?? "Update complete",
      tone: "default" as const,
    };
  }

  switch (summary.availabilityReason) {
    case "not_in_rollout":
      return {
        actionLabel: null,
        body: "The next update is not ready for this board yet.",
        headline: "No update ready",
        tone: "default" as const,
      };
    case "minimum_version_not_met":
      return {
        actionLabel: null,
        body: "This board needs a newer confirmed base firmware before the next release can install here.",
        headline: "No update ready",
        tone: "default" as const,
      };
    case "minimum_app_version_not_met":
      return {
        actionLabel: null,
        body: summary.availableRelease?.minimumAppVersion
          ? `This firmware needs app ${summary.availableRelease.minimumAppVersion} or newer before it can be started here.`
          : "This firmware needs a newer app build before it can be started here.",
        headline: "App update needed",
        tone: "default" as const,
      };
    case "minimum_app_version_unknown":
      return {
        actionLabel: null,
        body: "This firmware depends on an app-version check the current build cannot confirm yet.",
        headline: "App update needed",
        tone: "default" as const,
      };
    case "partition_layout_unknown":
      return {
        actionLabel: null,
        body: "This board can’t install updates over Wi‑Fi yet.",
        headline: "No update ready",
        tone: "default" as const,
      };
    case "device_not_active":
      return {
        actionLabel: null,
        body: "Only active boards can start firmware updates.",
        headline: "No update ready",
        tone: "default" as const,
      };
    default:
      return {
        actionLabel: null,
        body: "This board already has the latest firmware.",
        headline: "No update ready",
        tone: "default" as const,
      };
  }
}

export function DeviceFirmwareUpdateCard({
  device,
  proofScenario,
}: {
  device: AddOneDevice;
  proofScenario?: DeviceFirmwareProofScenario | null;
}) {
  const { error, isLoading, isStartingUpdate, startUpdate, summary } = useDeviceFirmwareUpdate(device, proofScenario);
  const copy = statusCopy(summary, device, isLoading, error ? plainProblem(error, "Open this page again to check.") : null);
  const pill = pillState(summary, error instanceof Error, isLoading);
  const currentVersion = summary?.currentFirmwareVersion ?? device.firmwareVersion;
  const targetVersion = summary?.availableRelease?.firmwareVersion ?? summary?.targetReleaseId ?? null;
  const showProgress =
    !!summary?.currentState &&
    (isFirmwareUpdateRunning(summary.currentState) || isFailureState(summary.currentState));

  // Nothing to do and nothing wrong: the version and one word are enough.
  const isQuiet = !showProgress && !copy.actionLabel && copy.tone !== "error" && !summary?.updateAvailable;

  const requestUpdate = () => {
    showDialog(
      "Install the update?",
      targetVersion
        ? `${device.name} will start installing ${targetVersion}. Keep the board on Wi‑Fi and power while it downloads and restarts.`
        : `AddOne will ask ${device.name} to start its firmware update. Keep the board on Wi‑Fi and power while it finishes.`,
      [
        {
          style: "cancel",
          text: "Cancel",
        },
        {
          text: copy.actionLabel ?? "Install",
          onPress: () => {
            void startUpdate().then(
              () => {},
              (requestError: unknown) => {
                showProblem(
                  "The update didn’t start",
                  requestError instanceof Error ? requestError.message : "The firmware update could not be requested.",
                  requestError,
                );
              },
            );
          },
        },
      ],
    );
  };

  return (
    <View>
      <SettingsRow detail={isQuiet ? pill.label : undefined} title="Software" value={currentVersion} />
      {isQuiet ? null : (
        <View style={{ gap: 14, paddingBottom: 16 }}>
          <View style={{ gap: SETTINGS_HEADER_GAP }}>
            <SettingsFieldLabel>{copy.headline}</SettingsFieldLabel>
            <SettingsNote tone={copy.tone === "error" ? "error" : "secondary"}>{copy.body}</SettingsNote>
          </View>
          {showProgress && summary?.currentState ? <FirmwareProgress state={summary.currentState} /> : null}
          {copy.actionLabel ? <Button disabled={!summary?.canRequestUpdate} label={copy.actionLabel} loading={isStartingUpdate} onPress={requestUpdate} /> : null}
        </View>
      )}
    </View>
  );
}
