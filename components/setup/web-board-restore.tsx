import { Stack, useRouter } from "expo-router";
import { ReactNode, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, useWindowDimensions, View } from "react-native";

import { StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { SettingsChoiceRow, SettingsGroup } from "@/components/settings/device-settings-scaffold";
import { OwnBoard } from "@/components/board/own-board";
import { BoardBeside } from "@/components/layout/board-beside";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import { Button } from "@/components/ui/button";
import { theme } from "@/constants/theme";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { askFirst } from "@/lib/dialog";
import { plainProblem, RESTORE_WAITING_MESSAGE } from "@/lib/device-command-messages";
import { listReplacementRestoreCandidates } from "@/lib/device-recovery";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { AddOneDevice } from "@/types/addone";

// waiting: the days are on their way, and the board hasn't answered yet.
type RestorePhase = "idle" | "working" | "waiting" | "done";
const WAITING_REFRESH_MS = 10_000;
// By then the board may have refused, which nothing here hears of: offer a new try.
const WAITING_PATIENCE_MS = 60_000;

/**
 * A board of this account that was factory reset and is connected again: its saved days go back on it,
 * once the person says so. The board may hold days of its own by then.
 */
export function RestoreResetBoardScreen({ device }: { device: AddOneDevice }) {
  const { refreshDevices, restoreRecoveringBoard } = useDeviceActions();
  const [phase, setPhase] = useState<RestorePhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const refresh = useRef(refreshDevices);
  refresh.current = refreshDevices;

  // The board takes its days whenever it is back, also after the wait here ran out.
  // Only "ready" is done: after a second factory reset the board still has none.
  if (phase === "waiting" && device.recoveryState === "ready") {
    setPhase("done");
  }
  useEffect(() => {
    if (phase !== "waiting") {
      return;
    }
    const timer = setInterval(() => {
      refresh.current({ probeDeviceId: device.id }).catch((cause: unknown) => console.warn("[restore] refresh failed", cause));
    }, WAITING_REFRESH_MS);
    const patience = setTimeout(() => setCanRetry(true), WAITING_PATIENCE_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(patience);
    };
  }, [device.id, phase]);

  async function restore() {
    setPhase("working");
    setCanRetry(false);
    setError(null);
    try {
      await restoreRecoveringBoard(device.id);
      setPhase("done");
    } catch (cause) {
      if (cause instanceof Error && cause.message === RESTORE_WAITING_MESSAGE) {
        setPhase("waiting");
        return;
      }
      setPhase("idle");
      setError(plainProblem(cause, "Your days couldn’t be brought back. Try again."));
    }
  }

  return (
    <RestoreLayout device={device} title={phase === "done" ? "Your board is back" : phase === "waiting" ? "Waiting for your board" : phase === "working" ? "Restoring your board" : "Bring your days back?"}>
      <RestoreText>
        {phase === "done"
          ? `${device.name} has its habit and days again.`
          : phase === "waiting"
            ? `${RESTORE_WAITING_MESSAGE} Keep it plugged in. This page changes when it’s done, and you can also leave it.`
            : phase === "working"
            ? "Your habit and days are going back onto the board. Keep it plugged in."
            : "This board was reset. Your account still has its habit and days. Bringing them back replaces anything on the board now."}
      </RestoreText>
      <RestoreStatus error={error} working={phase === "working" || phase === "waiting"} />
      {phase === "idle" ? <Button label={error ? "Try again" : "Bring my days back"} onPress={() => void restore()} /> : null}
      {phase === "waiting" && canRetry ? <Button label="Try again" onPress={() => void restore()} tone="secondary" /> : null}
      {phase === "done" || phase === "waiting" ? <HomeButton /> : null}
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
  const candidates = listReplacementRestoreCandidates(devices, device.id);
  const selected = candidates.find((candidate) => candidate.boardId === selectedBoardId) ?? candidates[0] ?? null;

  async function move() {
    if (!selected) {
      return;
    }
    const sure = await askFirst({
      title: `Move ${selected.boardName}?`,
      body: `Its days come along${selected.inApp ? "" : ", and its old board leaves your account"}. ${device.name} and its days are gone from this board for good.`,
      confirm: "Move habit",
      destructive: true,
    });
    if (!sure) {
      return;
    }
    setPhase("working");
    setError(null);
    try {
      await restoreOwnedBoard({
        appHabit: selected.inApp ? { replacesDays: true } : undefined,
        sourceBoardId: selected.boardId,
        sourceDeviceId: selected.deviceId,
        targetDeviceId: device.id,
      });
      setPhase("done");
    } catch (cause) {
      setPhase("idle");
      setError(plainProblem(cause, "The habit couldn’t be moved. Try again."));
    }
  }

  if (phase === "done") {
    return (
      <RestoreLayout device={device} title="Habit moved">
        <RestoreText>{`${device.name} is on this board now, with all its days.`}</RestoreText>
        <HomeButton />
      </RestoreLayout>
    );
  }

  if (!selected && phase === "idle") {
    return (
      <RestoreLayout device={device} title="Move a habit here">
        <RestoreText>There is no other habit in your account to move here.</RestoreText>
        <HomeButton />
      </RestoreLayout>
    );
  }

  return (
    <RestoreLayout device={device} title="Move a habit here">
      <RestoreText>
        {selected?.inApp && candidates.length === 1
          ? `${selected.boardName} moves from the app onto this board with all its days and takes the place of ${device.name}.`
          : `Choose the board this one replaces. Its habit and days move here and take the place of ${device.name}. The old board leaves your account; you can set it up again as a new one.`}
      </RestoreText>
      <View accessibilityRole="radiogroup">
        <SettingsGroup>
          {candidates.map((candidate) => (
            <SettingsChoiceRow
              disabled={phase === "working"}
              holdsName
              key={candidate.boardId}
              onPress={() => setSelectedBoardId(candidate.boardId)}
              selected={candidate.boardId === selected?.boardId}
              title={candidate.boardName}
            />
          ))}
        </SettingsGroup>
      </View>
      {device.isLive || phase === "working" ? null : (
        <RestoreText>This board is offline. Connect it first, then move the habit.</RestoreText>
      )}
      <RestoreStatus error={error} working={phase === "working"} />
      <Button disabled={!device.isLive} label="Move habit" loading={phase === "working"} onPress={() => void move()} />
    </RestoreLayout>
  );
}

function RestoreLayout({ children, device, title }: { children: ReactNode; device: AddOneDevice; title: string }) {
  const router = useRouter();
  const wide = isWideWebLayout(useWindowDimensions().width);
  return (
    <ScreenScrollView contentMaxWidth={theme.layout.narrowContentWidth} {...(wide ? WIDE_PAGE : null)}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ gap: 24 }}>
        <StudioHeader
          left={<StudioBack onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />}
          title={title}
        />
        <BoardBeside board={<OwnBoard device={device} />} gap={24} onPhone={false}>
          {children}
        </BoardBeside>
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
  return working ? <ActivityIndicator accessibilityLabel="Working" color={theme.colors.accent} /> : null;
}

function HomeButton() {
  const router = useRouter();
  return <Button label="Go to Home" onPress={() => router.dismissTo("/")} />;
}
