import { showDialog, showSheet } from "@/lib/dialog";
import { hush, sayProblem } from "@/lib/said";
import { showProblem } from "@/lib/problem-dialog";
import { demoTransport, useAddOneStore } from "@/store/addone-store";
import { StatusBar } from "expo-status-bar";
import { useNavigation, usePreventRemove } from "expo-router/react-navigation";
import { Stack, useRouter } from "expo-router";
import { HistoryWeek } from "@/components/board/history-week";
import { useAuth } from "@/hooks/use-auth";
import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PixelGrid } from "@/components/board/pixel-grid";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { StudioAction, StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { LoadingCard, StateCard } from "@/components/community/community-ui";
import { DayCountPicker } from "@/components/settings/goal-picker";
import { Button } from "@/components/ui/button";
import { DialogHeading } from "@/components/ui/dialog-content";
import { Said } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { HAS_NATIVE_BAR } from "@/lib/page-bar-options";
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
import { applySimpleHistoryUpdates, collectSimpleHistoryUpdates, simpleColumnDates, simpleDayLogPatch, simpleEditableColumnCount } from "@/lib/simple-history";
import { resolveDeviceWeekTarget } from "@/lib/device-history-view";
import { columnRange, shortDate, spokenDate } from "@/lib/history-dates";
import {
  applyBackdatedHabitStartTarget,
  finalizeHistoryDraftWeekTargetsForSave,
} from "@/lib/history-week-targets";
import { collectHistoryDraftUpdates, collectPastWeekBackfillUpdates } from "@/lib/history-draft";
import { isWideWebLayout } from "@/lib/web-layout";
import { type HistorySave, prepareHistorySave, requireSameHabit } from "@/lib/history-save";
import { historySaveProblem, plainProblem } from "@/lib/device-command-messages";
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

  usePreventRemove(isSaveInFlight || isDirty, ({ repeat }) => {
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
              repeat();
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
  const hasDaysBeforeStart = !simple && draftDevice.days.some((days, col) => days.some((_, row) => isCellBeforeHabitStart(draftDevice, row, col)));
  const explicitUpdates = useMemo(
    () => (simple ? collectSimpleHistoryUpdates(baseDevice, draftDevice) : collectHistoryDraftUpdates(baseDevice, draftDevice)),
    [baseDevice, draftDevice, simple],
  );
  const canRenderEditor = canEditHistory || hasEnteredEditor;
  const saveDisabled = !canEditHistory || isSaveInFlight || (!hasHabitStartChange && explicitUpdates.length === 0);
  const gridAvailableWidth = Math.max(320, boardViewport.width - 16 || width - 32);
  const gridAvailableHeight = Math.max(140, boardViewport.height - 16 || height - 64);

  const columnDates = useMemo<(string | null)[][]>(
    () => (simple ? Array.from({ length: 21 }, (_, col) => simpleColumnDates(draftDevice, col)) : draftDevice.dateGrid ?? []),
    [draftDevice, simple],
  );
  // The dates of the column in hand: the last one pressed, or on a computer the one under the pointer or the keys.
  const range = columnRange(columnDates[week]);
  const selectedDates = range && !simple && week === draftDevice.today.weekIndex ? `This week · ${range}` : range;

  /** "Monday, December 21". A day still to come says so, because pressing it does nothing. */
  function cellName(row: number, col: number) {
    const date = columnDates[col]?.[row];
    if (!date) return null;
    const name = spokenDate(date);
    return date === draftDevice.logicalToday ? `${name}, today` : date > draftDevice.logicalToday ? `${name}, still to come` : name;
  }

  async function handleRefreshAvailability() {
    hush("check board");
    setIsRefreshingAvailability(true);

    try {
      await refreshDevicesRef.current();
    } catch (error) {
      sayProblem("check board", plainProblem(error, "Could not check the board."));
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
        {isLandscape && !wideWeb && canRenderEditor && selectedDates ? (
          <View pointerEvents="none" style={{ position: "absolute", top: 0, right: 90, bottom: 0, left: 90, alignItems: "center", justifyContent: "center" }}>
            <Text adjustsFontSizeToFit maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 17, fontWeight: "600", letterSpacing: -0.35 }}>
              {selectedDates}
            </Text>
          </View>
        ) : null}
      </View>
    );
  }

  async function handleSave() {
    if (saveDisabled) {
      return;
    }

    setIsPersistingHistorySession(true);
    let isStartSaved = false;
    try {
      if (mode === "demo") {
        if (demoTransport) {
          await demoTransport.send("history", {
            revision: baseDevice.runtimeRevision,
            anchor: draftHabitStartLocalDate,
            updates: simple ? explicitUpdates : [...explicitUpdates, ...collectPastWeekBackfillUpdates(draftDevice, explicitUpdates)],
            targets: simple ? null : finalizeHistoryDraftWeekTargetsForSave(baseDevice, draftDevice),
          });
        } else {
          useAddOneStore.getState().saveDemoHistory(draftDevice);
        }
        setIsDirty(false);
        return;
      }
      requireSameHabit(baseDevice, device);
      if (simple) {
        const simpleUpdates = collectSimpleHistoryUpdates(baseDevice, draftDevice);
        let savedSimpleDevice = baseDevice;
        const prepare = (board: AddOneDevice): HistorySave => {
          requireSameHabit(baseDevice, board);
          savedSimpleDevice = applySimpleHistoryUpdates(board, simpleUpdates);
          const currentWeekStart = board.dateGrid?.[0]?.[0] ?? null;
          return {
            currentWeekStart,
            pendingMirror: { currentWeekStart, dayLog: simpleDayLogPatch(board, simpleUpdates), days: savedSimpleDevice.days },
            updates: simpleUpdates,
            weekTargets: null,
          };
        };
        await commitHistoryDraft(prepare(baseDevice), baseDevice.runtimeRevision, device.id, prepare);

        setBaseDevice(savedSimpleDevice);
        setDraftDevice(savedSimpleDevice);
        setIsDirty(false);
        return;
      }

      let nextBaseDevice = baseDevice;

      if (hasHabitStartChange && draftHabitStartLocalDate) {
        const refreshedDevice = await setActiveHabitStartDate(draftHabitStartLocalDate, baseDevice);
        isStartSaved = true;
        nextBaseDevice = refreshedDevice ?? {
          ...baseDevice,
          habitStartedOnLocal: draftHabitStartLocalDate,
        };
      }

      let { save, savedDevice } = prepareHistorySave(baseDevice, draftDevice, nextBaseDevice);
      if (save.updates.length > 0 || save.weekTargets) {
        await commitHistoryDraft(save, nextBaseDevice.runtimeRevision, device.id, (board) => {
          ({ save, savedDevice } = prepareHistorySave(baseDevice, draftDevice, board));
          return save;
        });
      }

      setBaseDevice(savedDevice);
      setDraftDevice(savedDevice);
      setIsDirty(false);
    } catch (error) {
      showProblem("History not saved", historySaveProblem(error, { isStartSaved }), error);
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
          <HistoryWeek device={draftDevice} palette={palette} col={simple ? Math.min(week, simpleEditableColumnCount(draftDevice) - 1) : week} select={setWeek}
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
            <Said center of="check board" top={12} />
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
                    caption={wideWeb ? selectedDates : null}
                    cells={buildBoardCells(draftDevice)}
                    cellName={cellName}
                    columnLabels={wideWeb ? columnDates.map((dates, col) => (!simple && col === draftDevice.today.weekIndex ? "This week" : dates[0] ? shortDate(dates[0]) : "")) : undefined}
                    footerHint={
                      simple
                        ? "Tap a day to change it. Newest days are on the left."
                        : hasDaysBeforeStart
                          ? "Days with a cross are before this habit started. Tap one to start earlier."
                          : "Tap a day to change it. The newest week is on the left."
                    }
                    highlightToday={simple ? getTodayHighlight(draftDevice) : undefined}
                    isCellLocked={(row, col) => isCellBeforeHabitStart(draftDevice, row, col)}
                    maxWidth={2200}
                    mode="edit"
                    onColumn={(col) => {
                      // A column before the first day has no dates: the heading keeps the last one that has.
                      if (!simple || columnRange(columnDates[col])) setWeek(col);
                    }}
                    onLockedCellPress={handleLockedCellPress}
                    onCellPress={(row, col) => {
                      if (isSaveInFlight) {
                        return;
                      }

                      setDraftDevice((current) => toggleHistoryCellLocal(current, row, col));
                      setIsDirty(true);
                    }}
                    palette={palette}
                    selectedColumn={week}
                    rowLabels={wideWeb && !simple ? WEEKDAY_LABELS : undefined}
                    showWeekNumbers={!simple}
                    statusRow={!simple}
                    tabCell={getTodayHighlight(draftDevice)}
                  />
              </View>
            </View>
          </View>
        )}
      </View>

      {/* Sideways, and in a browser, the page has its own controls. Upright, HistoryWeek fills the bar. */}
      {isLandscape || !HAS_NATIVE_BAR ? <Stack.Screen options={{ headerShown: false }} /> : null}
    </>
  );
}
