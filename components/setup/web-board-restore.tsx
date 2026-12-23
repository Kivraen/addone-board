import { Stack, useRouter } from "expo-router";
import { ReactNode, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

import { StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { ConfirmPanel } from "@/components/community/community-ui";
import { NoticeButton } from "@/components/setup/web-usb-setup-notice";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import { theme } from "@/constants/theme";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { listReplacementRestoreCandidates } from "@/lib/device-recovery";
import { AddOneDevice } from "@/types/addone";

type RestorePhase = "idle" | "working" | "done";

/**
 * A board of this account that was factory reset and is connected again: its saved days go back on it,
 * once the person says so. The board may hold days of its own by then.
 */
export function RestoreResetBoardScreen({ device }: { device: AddOneDevice }) {
  const { restoreRecoveringBoard } = useDeviceActions();
  const [phase, setPhase] = useState<RestorePhase>("idle");
  const [error, setError] = useState<string | null>(null);

  async function restore() {
    setPhase("working");
    setError(null);
    try {
      await restoreRecoveringBoard(device.id);
      setPhase("done");
    } catch (cause) {
      setPhase("idle");
      setError(cause instanceof Error ? cause.message : "We couldn’t restore the board.");
    }
  }

  return (
    <RestoreLayout title={phase === "done" ? "Your board is back" : phase === "working" ? "Restoring your board" : "Bring your days back?"}>
      <RestoreText>
        {phase === "done"
          ? `${device.name} has its habit and days again.`
          : phase === "working"
            ? "Your habit and days are going back onto the board. Keep it plugged in."
            : "This board was reset. Your account still has its habit and days. Bringing them back replaces anything on the board now."}
      </RestoreText>
      <RestoreStatus error={error} working={phase === "working"} />
      {phase === "idle" ? <NoticeButton label={error ? "Try again" : "Bring my days back"} onPress={() => void restore()} primary /> : null}
      {phase === "done" ? <HomeButton /> : null}
    </RestoreLayout>
  );
}

/** Moves the habit of another board onto this one, which replaces it. */
export function MoveHabitScreen({ device }: { device: AddOneDevice }) {
  const { devices } = useDevices();
  const { restoreOwnedBoard } = useDeviceActions();
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const [phase, setPhase] = useState<RestorePhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const candidates = listReplacementRestoreCandidates(devices, device.id);
  const selected = candidates.find((candidate) => candidate.boardId === selectedBoardId) ?? candidates[0] ?? null;

  async function move() {
    if (!selected) {
      return;
    }
    setIsConfirming(false);
    setPhase("working");
    setError(null);
    try {
      await restoreOwnedBoard({
        sourceBoardId: selected.boardId,
        sourceDeviceId: selected.deviceId,
        targetDeviceId: device.id,
      });
      setPhase("done");
    } catch (cause) {
      setPhase("idle");
      setError(cause instanceof Error ? cause.message : "We couldn’t move the habit.");
    }
  }

  if (phase === "done") {
    return (
      <RestoreLayout title="Habit moved">
        <RestoreText>{`${device.name} is on this board now, with all its days.`}</RestoreText>
        <HomeButton />
      </RestoreLayout>
    );
  }

  if (!selected && phase === "idle") {
    return (
      <RestoreLayout title="Move a habit here">
        <RestoreText>There is no other board in your account to move a habit from.</RestoreText>
        <HomeButton />
      </RestoreLayout>
    );
  }

  return (
    <RestoreLayout title="Move a habit here">
      <RestoreText>
        Choose the board this one replaces. Its habit and days move here, and the old board leaves your account.
        Anything recorded on this board is replaced.
      </RestoreText>
      <View accessibilityRole="radiogroup" style={{ gap: 12 }}>
        {candidates.map((candidate) => {
          const checked = candidate.boardId === selected?.boardId;
          return (
            <Pressable
              key={candidate.boardId}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled: phase === "working" }}
              aria-checked={checked}
              disabled={phase === "working"}
              onPress={() => {
                setSelectedBoardId(candidate.boardId);
                setIsConfirming(false);
              }}
              style={{
                backgroundColor: theme.colors.bgElevated,
                borderColor: checked ? theme.colors.accentSuccess : theme.colors.borderStrong,
                borderRadius: theme.radius.card,
                borderWidth: 1,
                padding: 18,
              }}
            >
              <Text style={{ color: theme.colors.textPrimary, fontSize: 18, fontWeight: "600" }}>
                {candidate.boardName}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {device.isLive || phase === "working" ? null : (
        <RestoreText>This board is offline. Connect it first, then move the habit.</RestoreText>
      )}
      <RestoreStatus error={error} working={phase === "working"} />
      {isConfirming && selected && device.isLive ? (
        <ConfirmPanel
          body="Its habit and days move to this board. The old board leaves your account, and anything recorded here is replaced."
          confirmLabel="Move habit"
          destructive
          onCancel={() => setIsConfirming(false)}
          onConfirm={() => void move()}
          title={`Move ${selected.boardName}?`}
        />
      ) : (
        <NoticeButton
          disabled={phase === "working" || !device.isLive}
          label={phase === "working" ? "Moving…" : "Move habit"}
          onPress={() => setIsConfirming(true)}
          primary
        />
      )}
    </RestoreLayout>
  );
}

function RestoreLayout({ children, title }: { children: ReactNode; title: string }) {
  const router = useRouter();

  return (
    <ScreenScrollView contentMaxWidth={theme.layout.narrowContentWidth}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ gap: 24 }}>
        <StudioHeader
          left={<StudioBack onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />}
          title={title}
        />
        {children}
      </View>
    </ScreenScrollView>
  );
}

function RestoreText({ children }: { children: ReactNode }) {
  return <Text style={{ color: theme.colors.textSecondary, fontSize: 17, lineHeight: 25 }}>{children}</Text>;
}

function RestoreStatus({ error, working }: { error: string | null; working: boolean }) {
  if (error) {
    return (
      <Text accessibilityRole="alert" style={{ color: theme.colors.statusErrorMuted, fontSize: 16, lineHeight: 23 }}>
        {error}
      </Text>
    );
  }
  return working ? <ActivityIndicator accessibilityLabel="Working" color={theme.colors.accentSuccess} /> : null;
}

function HomeButton() {
  const router = useRouter();
  return <NoticeButton label="Go to Home" onPress={() => router.dismissTo("/")} primary />;
}
