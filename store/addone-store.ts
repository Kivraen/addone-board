import { create } from "zustand";

import { boardPalettes } from "@/constants/palettes";
import { demoAppHabit, demoDevicesForCount, resolveDemoBoardCount } from "@/lib/mock-data";
import { appRuntimeMode } from "@/lib/env";
import { buildRuntimeBoardProjection } from "@/lib/runtime-board-projection";
import { buildBoardCells, getMergedPalette, resolveBoardMode, toggleHistoryCell, toggleToday } from "@/lib/board";
import { recalculateDemoTotals, switchDemoBoardMode } from "@/lib/demo-board-modes";
import { AddOneDevice, BoardMode, BoardPalette } from "@/types/addone";

interface AddOneState {
  activeDeviceId: string;
  devices: AddOneDevice[];
  activeDevice: () => AddOneDevice;
  activePalette: () => BoardPalette;
  setActiveDevice: (deviceId: string) => void;
  /** A habit without a board, as start_app_habit makes it. */
  startDemoAppHabit: (habit: { dailyMinimum: string; habitName: string; weeklyTarget: number | null }) => void;
  /** The sample's setup: the habit in the app is on a board from here on. */
  moveDemoAppHabitToBoard: () => void;
  removeDemoAppHabit: () => void;
  /** The named board, else the selected one: a tap on one home page never lands on another. */
  toggleToday: (deviceId?: string) => void;
  saveDemoHistory: (device: AddOneDevice) => void;
  /** Habit details and mode, as the settings and setup screens save them. Switching mode keeps every day. */
  saveDemoHabit: (params: {
    boardMode?: BoardMode;
    dailyMinimum: string;
    deviceId?: string;
    habitName: string;
    weeklyTarget: number;
  }) => void;
  toggleHistoryCell: (row: number, col: number) => void;
  setPalette: (paletteId: string) => void;
  setResetTime: (value: string) => void;
  setTimezone: (value: string) => void;
  setWeeklyTarget: (value: number) => void;
  setAutoBrightness: (value: boolean) => void;
}

function updateDevice(devices: AddOneDevice[], activeDeviceId: string, updater: (device: AddOneDevice) => AddOneDevice) {
  return devices.map((device) => (device.id === activeDeviceId ? updater(device) : device));
}

function recalculate(device: AddOneDevice): AddOneDevice {
  return { ...recalculateDemoTotals(device), syncState: "online", runtimeRevision:device.runtimeRevision+1,
    lastSnapshotAt: new Date().toISOString() };
}

function nextResetLabel(resetTime: string) {
  return resetTime === "00:00" ? "Resets at midnight" : `Resets at ${resetTime}`;
}

// Demo mode shows one board unless asked for more (see resolveDemoBoardCount).
const initialDevices = demoDevicesForCount(
  resolveDemoBoardCount({
    env: process.env.EXPO_PUBLIC_DEMO_BOARD_COUNT,
    search: process.env.EXPO_OS === "web" ? globalThis.location?.search : undefined,
  }),
);

export const useAddOneStore = create<AddOneState>((set, get) => ({
  activeDeviceId: initialDevices[0]?.id ?? "",
  devices: initialDevices,
  activeDevice: () => get().devices.find((device) => device.id === get().activeDeviceId) ?? get().devices[0],
  activePalette: () => {
    const device = get().activeDevice();
    return boardPalettes.find((palette) => palette.id === device.paletteId) ?? boardPalettes[0];
  },
  setActiveDevice: (deviceId) => set({ activeDeviceId: deviceId }),
  startDemoAppHabit: (habit) =>
    set((state) => {
      const goal = demoAppHabit(habit);
      const started = habit.weeklyTarget === null ? switchDemoBoardMode(goal, { boardMode: "simple", weeklyTarget: goal.weeklyTarget }) : goal;
      return { activeDeviceId: started.id, devices: [...state.devices.filter((device) => !device.inApp), started] };
    }),
  moveDemoAppHabitToBoard: () => set((state) => ({ devices: state.devices.map((device) => (device.inApp ? { ...device, inApp: false } : device)) })),
  removeDemoAppHabit: () => set((state) => ({ devices: state.devices.filter((device) => !device.inApp) })),
  saveDemoHistory: draft => set(state=>({
    devices:updateDevice(state.devices, draft.id, ()=>recalculate(draft)),
  })),
  saveDemoHabit: (params) =>
    set((state) => ({
      devices: updateDevice(state.devices, params.deviceId ?? state.activeDeviceId, (device) => {
        const named = { ...device, dailyMinimum: params.dailyMinimum, name: params.habitName };
        const boardMode = params.boardMode ?? resolveBoardMode(device);
        if (boardMode !== resolveBoardMode(device) || (boardMode === "goal" && params.weeklyTarget !== device.weeklyTarget)) {
          return recalculate(switchDemoBoardMode(named, { boardMode, weeklyTarget: params.weeklyTarget }));
        }

        return recalculate({ ...named, weeklyTarget: params.weeklyTarget });
      }),
    })),
  toggleToday: (deviceId) =>
    set(state => ({
      devices: updateDevice(state.devices,deviceId ?? state.activeDeviceId,device=>recalculate(toggleToday(device))),
    })),
  toggleHistoryCell: (row, col) =>
    set((state) => ({
      devices: updateDevice(state.devices, state.activeDeviceId, (device) => toggleHistoryCell(device, row, col)),
    })),
  setPalette: (paletteId) =>
    set((state) => ({
      devices: updateDevice(state.devices, state.activeDeviceId, (device) => ({
        ...device,
        paletteId,
      })),
    })),
  setResetTime: (value) =>
    set((state) => ({
      devices: updateDevice(state.devices, state.activeDeviceId, (device) => ({
        ...device,
        nextResetLabel: nextResetLabel(value),
        resetTime: value,
      })),
    })),
  setTimezone: (value) =>
    set((state) => ({
      devices: updateDevice(state.devices, state.activeDeviceId, (device) => ({
        ...device,
        timezone: value.trim() || device.timezone,
      })),
    })),
  setWeeklyTarget: (value) =>
    set((state) => ({
      devices: updateDevice(state.devices, state.activeDeviceId, (device) => ({
        ...device,
        weeklyTarget: value,
      })),
    })),
  setAutoBrightness: (value) =>
    set((state) => ({
      devices: updateDevice(state.devices, state.activeDeviceId, (device) => ({
        ...device,
        autoBrightness: value,
      })),
    })),
}));

// Only the local Expo simulator export supplies a transport. Keep the normal
// demo store (including review preview) and the cloud path independent of it.
interface DemoTransport {
  connect(api: {
    project: typeof buildRuntimeBoardProjection;
    palette: typeof getMergedPalette;
    receive: (snapshot: Partial<AddOneDevice>) => ReturnType<typeof buildBoardCells>;
  }): void;
  send(action: string, payload?: object): Promise<void>;
}

export const demoTransport =
  process.env.EXPO_OS === "web" && process.env.EXPO_PUBLIC_LOCAL_SIMULATOR === "1" && appRuntimeMode === "demo"
    ? (globalThis as { addOneDemo?: DemoTransport }).addOneDemo
    : undefined;

demoTransport?.connect({
  project: buildRuntimeBoardProjection,
  palette: getMergedPalette,
  receive(snapshot) {
    const device = recalculateDemoTotals({ ...initialDevices[0], ...snapshot });
    useAddOneStore.setState({ devices: [device], activeDeviceId: device.id });
    return buildBoardCells(device);
  },
});
