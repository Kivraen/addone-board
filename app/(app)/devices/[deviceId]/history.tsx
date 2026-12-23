import { showDialog, showSheet, showToast } from "@/lib/dialog";
import { demoTransport, useAddOneStore } from "@/store/addone-store";
import { StatusBar } from "expo-status-bar";
import { useNavigation, usePreventRemove } from "@react-navigation/native";
import { Stack, useNavigationContainerRef, useRouter } from "expo-router";
import { HistoryWeek } from "@/components/board/history-week";
import { useAuth } from "@/hooks/use-auth";
import { useEffect, useMemo, useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PixelGrid } from "@/components/board/pixel-grid";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { StudioAction, StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { LoadingCard, StateCard } from "@/components/community/community-ui";
import { DayCountPicker } from "@/components/settings/goal-picker";
import { Button } from "@/components/ui/button";
import { DialogHeading } from "@/components/ui/dialog-content";
import { theme } from "@/constants/theme";
import { useDeviceActions, useDisplayedDevice } from "@/hooks/use-devices";
import { useSwipeBackLock } from "@/hooks/use-swipe-back-lock";
import { useWebUnsavedGuard } from "@/hooks/use-web-unsaved-guard";
import {
  buildBoardCells,
  getMergedPalette,
  getTodayHighlight,
  isCellBeforeHabitStart,
  isSimpleBoard,
  resolveHabitStartLocalDate,
  toggleHistoryCell as toggleHistoryCellLocal,
} from "@/lib/board";
import { applySimpleHistoryUpdates, collectSimpleHistoryUpdates, simpleDayLogPatch } from "@/lib/simple-history";
import { resolveDeviceWeekTarget } from "@/lib/device-history-view";
import {
  applyBackdatedHabitStartTarget,
  finalizeHistoryDraftWeekTargetsForSave,
} from "@/lib/history-week-targets";
import { buildHistorySave, collectHistoryDraftUpdates, collectPastWeekBackfillUpdates } from "@/lib/history-draft";
import { isWideWebLayout } from "@/lib/web-layout";
import { connectionGraceState } from "@/lib/device-connection";
import { AddOneDevice } from "@/types/addone";

const HISTORY_CONNECTION_RECHECK_MS = 2_000;
const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Week"];


interface PendingBackdateTargetSelection {
  localDate: string;
  previousHabitStartLocalDate: string | null;
}

function shiftLocalDate(localDate: string, days: number) {
  const date = new Date(`${localDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function formatHistoryDateLabel(localDate: string) {
  return new Date(`${localDate}T00:00:00.000Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
    year: "numeric",
  });
}

function backdateTargetPromptBody(selection: PendingBackdateTargetSelection) {
  const previousStart = selection.previousHabitStartLocalDate;
  if (!previousStart) {
    return "How many days counted as a good week for the newly added history?";
  }

  return `How many days counted as a good week from ${formatHistoryDateLabel(selection.localDate)} to ${formatHistoryDateLabel(
    shiftLocalDate(previousStart, -1),
  )}?`;
}

export default function DeviceHistoryRoute() {
  const navigation = useNavigation();
  const rootNavigation = useNavigationContainerRef();
  const router = useRouter();
  // After a reload in a browser there is no earlier screen to go back to.
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : router.replace("/"));
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const routedDevice = useRoutedDevice();
  // The editor works on the mirrored board; the optimistic today cell is left out, as before.
  const device = useDisplayedDevice(routedDevice, { todayToggleSession: false }).view?.device ?? routedDevice;
  const {
    commitHistoryDraft,
    isUpdatingHabitStartDate,
    isSavingHistoryDraft,
    refreshDevices,
    refreshRuntimeSnapshot,
    setActiveHabitStartDate,
  } = useDeviceActions();
  const [baseDevice, setBaseDevice] = useState(device);
  const [draftDevice, setDraftDevice] = useState(device);
  const [isDirty, setIsDirty] = useState(false);
  const [leavingForHome, setLeavingForHome] = useState(false);
  const [week, setWeek] = useState(device.today.weekIndex);
  const { mode } = useAuth();
  const [isRefreshingAvailability, setIsRefreshingAvailability] = useState(false);
  const [isPersistingHistorySession, setIsPersistingHistorySession] = useState(false);
  const [hasEnteredEditor, setHasEnteredEditor] = useState(false);
  const [boardViewport, setBoardViewport] = useState({ height: 0, width: 0 });
  const refreshDevicesRef = useRef(refreshDevices);
  const refreshRuntimeSnapshotRef = useRef(refreshRuntimeSnapshot);

  const isLandscape = width > height;
  const wideWeb = isWideWebLayout(width);
  const historyConnectionState = connectionGraceState(device);
  const canEditHistory = mode === "demo" ? !demoTransport || device.isLive : historyConnectionState === "online";

  useEffect(() => {
    refreshDevicesRef.current = refreshDevices;
  }, [refreshDevices]);

  useEffect(() => {
    refreshRuntimeSnapshotRef.current = refreshRuntimeSnapshot;
  }, [refreshRuntimeSnapshot]);

  useEffect(() => {
    if (canEditHistory) {
      setHasEnteredEditor(true);
    }
  }, [canEditHistory]);

  useEffect(() => {
    setHasEnteredEditor(canEditHistory);
  }, [canEditHistory, device.id]);

  const isSaveInFlight = isPersistingHistorySession || isSavingHistoryDraft || isUpdatingHabitStartDate;

  usePreventRemove(isSaveInFlight || isDirty, ({ data }) => {
    if (isSaveInFlight) {
      showDialog("Saving history", "AddOne is still applying your history changes.");
      return;
    }

    if (!isDirty) {
      return;
    }

    showDialog("Discard changes?", "Your unsaved history edits will be lost.", [
      { style: "cancel", text: "Stay" },
      {
        style: "destructive",
        text: "Discard",
          onPress: () => {
            setDraftDevice(baseDevice);
            setIsDirty(false);
            if (navigation.canGoBack()) {
              // Sent from this page, a step meant for the pages around it would be ignored.
              rootNavigation.dispatch(data.action);
            } else {
              setLeavingForHome(true);
            }
          },
      },
    ]);
  });

  // With no earlier screen, leave once the edits are gone and nothing holds this one back.
  useEffect(() => {
    if (leavingForHome && !isDirty) {
      router.replace("/");
    }
  }, [isDirty, leavingForHome, router]);

  // For as long as days can be changed: a lock set by the first change comes too late for a quick swipe.
  useSwipeBackLock(canEditHistory || isSaveInFlight || isDirty);
  useWebUnsavedGuard(isSaveInFlight || isDirty, () => goBack());

  const deviceSyncKey = `${device.id}:${device.runtimeRevision}:${device.lastSnapshotAt ?? ""}`;

  useEffect(() => {
    setBaseDevice(device);
    setDraftDevice(device);
    setIsDirty(false);
  }, [device.id]);

  useEffect(() => {
    if (!canEditHistory) {
      return;
    }

    void refreshRuntimeSnapshotRef.current(device.id).catch((error) => {
      console.warn("Failed to refresh live board for history draft", error);
    });
  }, [canEditHistory, device.id]);

  useEffect(() => {
    if (historyConnectionState !== "checking") {
      setIsRefreshingAvailability(false);
      return;
    }

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const runRefresh = async () => {
      if (cancelled) {
        return;
      }

      setIsRefreshingAvailability(true);

      try {
        await refreshDevicesRef.current();
      } catch (error) {
        if (!cancelled) {
          console.warn("Failed to refresh history editor availability", error);
        }
      } finally {
        if (!cancelled) {
          setIsRefreshingAvailability(false);
          timeoutId = setTimeout(() => {
            void runRefresh();
          }, HISTORY_CONNECTION_RECHECK_MS);
        }
      }
    };

    void runRefresh();

    return () => {
      cancelled = true;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    };
  }, [historyConnectionState]);

  useEffect(() => {
    if (isDirty) {
      return;
    }

    setBaseDevice(device);
    setDraftDevice(device);
  }, [deviceSyncKey, device, isDirty]);

  const palette = getMergedPalette(draftDevice.paletteId, draftDevice.customPalette);
  const baseHabitStartLocalDate = resolveHabitStartLocalDate(baseDevice);
  const draftHabitStartLocalDate = resolveHabitStartLocalDate(draftDevice);
  const hasHabitStartChange = baseHabitStartLocalDate !== draftHabitStartLocalDate;
  // Simple: days from the era start to today, no week goals, no start-date moves.
  const simple = isSimpleBoard(draftDevice);
  const explicitUpdates = useMemo(
    () => (simple ? collectSimpleHistoryUpdates(baseDevice, draftDevice) : collectHistoryDraftUpdates(baseDevice, draftDevice)),
    [baseDevice, draftDevice, simple],
  );
  const canRenderEditor = canEditHistory || hasEnteredEditor;
  const saveDisabled = !canEditHistory || isSaveInFlight || (!hasHabitStartChange && explicitUpdates.length === 0);
  const gridAvailableWidth = Math.max(320, boardViewport.width - 16 || width - 32);
  const gridAvailableHeight = Math.max(140, boardViewport.height - 16 || height - 64);

  async function handleRefreshAvailability() {
    setIsRefreshingAvailability(true);

    try {
      await refreshDevicesRef.current();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not check the board.", "error");
    } finally {
      setIsRefreshingAvailability(false);
    }
  }

  function renderTopControls() {
    return (
      <View
        style={{
          position: "absolute",
          top: wideWeb ? 28 : insets.top + 10,
          right: wideWeb ? 40 : insets.right + 16,
          left: wideWeb ? 40 : insets.left + 16,
          zIndex: 20,
        }}
      >
        <StudioHeader
          action={<StudioAction accessibilityLabel="Save history" busy={isSaveInFlight} disabled={saveDisabled} label="Save" onPress={() => void handleSave()} />}
          left={<StudioBack onPress={() => goBack()} />}
          // On its side a phone has no room for it: it would lie on the lights.
          title={isLandscape && !wideWeb ? "" : "History"}
        />
      </View>
    );
  }

  async function handleSave() {
    if (saveDisabled) {
      return;
    }

    setIsPersistingHistorySession(true);
    try {
      if (mode === "demo") {
        if (demoTransport) {
          await demoTransport.send("history", {
            revision: baseDevice.runtimeRevision,
            anchor: draftHabitStartLocalDate,
            updates: simple ? explicitUpdates : [...explicitUpdates, ...collectPastWeekBackfillUpdates(draftDevice, explicitUpdates)],
            targets: simple ? null : finalizeHistoryDraftWeekTargetsForSave(baseDevice, draftDevice.weekTargets ?? null),
          });
        } else {
          useAddOneStore.getState().saveDemoHistory(draftDevice);
        }
        setIsDirty(false);
        return;
      }
      if (simple) {
        const simpleUpdates = collectSimpleHistoryUpdates(baseDevice, draftDevice);
        const savedSimpleDevice = applySimpleHistoryUpdates(baseDevice, simpleUpdates);
        if (simpleUpdates.length > 0) {
          const currentWeekStart = baseDevice.dateGrid?.[0]?.[0] ?? null;
          await commitHistoryDraft(simpleUpdates, baseDevice.runtimeRevision, device.id, {
            currentWeekStart,
            pendingMirror: {
              currentWeekStart,
              dayLog: simpleDayLogPatch(baseDevice, simpleUpdates),
              days: savedSimpleDevice.days,
            },
            weekTargets: null,
          });
        }

        setBaseDevice(savedSimpleDevice);
        setDraftDevice(savedSimpleDevice);
        setIsDirty(false);
        return;
      }

      let nextBaseDevice = baseDevice;

      if (hasHabitStartChange && draftHabitStartLocalDate) {
        const refreshedDevice = await setActiveHabitStartDate(draftHabitStartLocalDate, device.id);
        nextBaseDevice = refreshedDevice ?? {
          ...baseDevice,
          habitStartedOnLocal: draftHabitStartLocalDate,
        };
      }

      const { saved, updates } = buildHistorySave(baseDevice, draftDevice, nextBaseDevice);
      const nextWeekTargets = finalizeHistoryDraftWeekTargetsForSave(
        baseDevice,
        Array.isArray(draftDevice.weekTargets) && draftDevice.weekTargets.length === draftDevice.days.length
          ? [...draftDevice.weekTargets]
          : null,
      );
      const currentWeekStart = nextBaseDevice.dateGrid?.[0]?.[0] ?? null;
      const savedDevice = { ...saved, weekTargets: nextWeekTargets };

      if (updates.length > 0 || nextWeekTargets) {
        await commitHistoryDraft(updates, nextBaseDevice.runtimeRevision, device.id, {
          currentWeekStart,
          pendingMirror: {
            currentWeekStart,
            days: savedDevice.days,
            habitStartedOnLocal: savedDevice.habitStartedOnLocal,
            weekTargets: nextWeekTargets ?? undefined,
          },
          weekTargets: nextWeekTargets,
        });
      }

      setBaseDevice(savedDevice);
      setDraftDevice(savedDevice);
      setIsDirty(false);
    } catch (error) {
      showDialog("History not saved", error instanceof Error ? error.message : "The board did not take the changes. Try again.");
    } finally {
      setIsPersistingHistorySession(false);
    }
  }

  function handleBackdateHabitStart(localDate: string, row: number, col: number, weeklyTarget: number) {
    setDraftDevice((current) => toggleHistoryCellLocal(applyBackdatedHabitStartTarget(current, localDate, weeklyTarget), row, col));
    setIsDirty(true);
  }

  function handleLockedCellPress(row: number, col: number) {
    if (isSaveInFlight) {
      return;
    }

    const localDate = draftDevice.dateGrid?.[col]?.[row];
    if (!localDate) {
      return;
    }

    if (col === 0) {
      setDraftDevice((current) =>
        toggleHistoryCellLocal(
          applyBackdatedHabitStartTarget(current, localDate, resolveDeviceWeekTarget(current, 0)),
          row,
          col,
        ),
      );
      setIsDirty(true);
      return;
    }

    const question = backdateTargetPromptBody({ localDate, previousHabitStartLocalDate: resolveHabitStartLocalDate(draftDevice) });
    showSheet("Start earlier?", (close) => (
      <View style={{ gap: 24 }}>
        <DialogHeading message={question}>Start earlier?</DialogHeading>
        <DayCountPicker
          onChange={(days) => {
            close();
            handleBackdateHabitStart(localDate, row, col, days);
          }}
          value={null}
        />
        <Button label="Cancel" onPress={close} tone="secondary" />
      </View>
    ));
  }

  return (
    <>
      <View style={{ flex: 1, backgroundColor: theme.colors.bgBase }}>
        <StatusBar hidden={isLandscape} animated style="light" />

        {!isLandscape ? (
          <HistoryWeek device={draftDevice} palette={palette} col={week} select={setWeek}
            back={()=>goBack()} saving={isSaveInFlight} saveDisabled={saveDisabled} save={handleSave}
            online={canEditHistory} refresh={handleRefreshAvailability} refreshing={isRefreshingAvailability}
            toggle={(row,col)=>{
              if (!canEditHistory || isSaveInFlight) return;
              if (isCellBeforeHabitStart(draftDevice,row,col)) return handleLockedCellPress(row,col);
              setDraftDevice(current=>toggleHistoryCellLocal(current,row,col));
              setIsDirty(true);
            }}/>
        ) : !canRenderEditor ? (
          <View style={{ flex: 1, justifyContent: "center" }}>
            {renderTopControls()}
            {historyConnectionState === "checking" ? (
              <LoadingCard label="Checking the board" />
            ) : (
              <StateCard
                actionLabel="Check again"
                actionLoading={isRefreshingAvailability}
                body="Days can only be changed while the board is online."
                icon="offline"
                onAction={() => void handleRefreshAvailability()}
                title="The board is offline"
              />
            )}
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            {renderTopControls()}

            <View
              style={{
                flex: 1,
                minHeight: 0,
                paddingTop: insets.top + 68,
                paddingRight: insets.right + 10,
                paddingBottom: insets.bottom + 10,
                paddingLeft: insets.left + 10,
              }}
            >
              <View
                onLayout={(event) => {
                  const { height: nextHeight, width: nextWidth } = event.nativeEvent.layout;
                  if (Math.abs(nextHeight - boardViewport.height) > 1 || Math.abs(nextWidth - boardViewport.width) > 1) {
                    setBoardViewport({ height: nextHeight, width: nextWidth });
                  }
                }}
                style={{
                  flex: 1,
                  minHeight: 0,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                  <PixelGrid
                    availableHeight={gridAvailableHeight}
                    availableWidth={gridAvailableWidth}
                    cells={buildBoardCells(draftDevice)}
                    footerHint={
                      simple
                        ? "Tap a day to change it. Newest days are on the left."
                        : "Dimmed days are before this habit started. Tap one to start earlier."
                    }
                    highlightToday={simple ? getTodayHighlight(draftDevice) : undefined}
                    isCellLocked={(row, col) => isCellBeforeHabitStart(draftDevice, row, col)}
                    maxWidth={2200}
                    mode="edit"
                    onLockedCellPress={handleLockedCellPress}
                    onCellPress={(row, col) => {
                      if (isSaveInFlight) {
                        return;
                      }

                      setDraftDevice((current) => toggleHistoryCellLocal(current, row, col));
                      setIsDirty(true);
                    }}
                    palette={palette}
                    rowLabels={wideWeb && !simple ? WEEKDAY_LABELS : undefined}
                    showWeekNumbers={!simple}
                    statusRow={!simple}
                  />
              </View>
            </View>
          </View>
        )}
      </View>

      <Stack.Screen
        options={{
          headerShown: false,
        }}
      />
    </>
  );
}
