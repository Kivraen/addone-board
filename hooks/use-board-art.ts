import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/hooks/use-auth";
import {
  DAILY_PIECE,
  DEFAULT_ART_SETTINGS,
  dailyPieceId,
  daysLight as daysLightAt,
  animationColors,
  animationFor,
  checkInStart,
  endOf,
  habitFrame,
  levelOf,
  NO_ANIMATION,
  phaseAt,
  runFrame,
  startRun,
  withLight,
  type ArtPhase,
  type ArtRun,
  type ArtScene,
  type ArtSettings,
} from "@/lib/board-art/after-checkin";
import { pieceById, pieceOfDay, type ArtPicture } from "@/lib/board-art/collection";
import { drawingData, isDrawingId, nextDrawingName, readDrawing, type Drawing } from "@/lib/board-art/drawing";
import { artChoice, nextDailyPiece } from "@/lib/board-art/send";
import { deviceClock } from "@/lib/device-timezone";
import { showToast } from "@/lib/dialog";
import { fetchSentDrawing, sendBoardArtFromApp } from "@/lib/supabase/addone-repository";
import { buildBoardCells, getMergedPalette, getTodayHighlight, isSimpleBoard } from "@/lib/board";
import { useAppUiStore } from "@/store/app-ui-store";
import { drawingsOf, useBoardArtStore } from "@/store/board-art-store";
import type { AddOneDevice, PixelCellState } from "@/types/addone";

/** The sample board shows from the first press what it can do. */
const SAMPLE_SETTINGS: ArtSettings = { ...DEFAULT_ART_SETTINGS, piece: "starry", show: "piece" };

/** A connected board reports a new choice within seconds. */
const CONFIRM_MS = 45_000;

/** The board's clock and the phone's may differ by this much. */
const CLOCKS_APART_MS = 3000;

/** What this board does after a check-in, and changing it. */
export function useBoardArt(device: AddOneDevice) {
  const { mode } = useAuth();
  const sample = useBoardArtStore((state) => state.sampleSettings[device.id]);
  const pending = useBoardArtStore((state) => state.pending[device.id]);
  const saveSample = useBoardArtStore((state) => state.saveSample);
  const setPending = useBoardArtStore((state) => state.setPending);
  const demo = mode === "demo";
  const supported = (device.artCaps ?? 0) >= 1;
  const reported = useMemo<ArtSettings>(() => {
    const { settings } = device.art ?? { settings: DEFAULT_ART_SETTINGS };
    return dailyPieceId(settings.piece) ? { ...settings, piece: DAILY_PIECE } : settings;
  }, [device.art]);
  const settings = useMemo<ArtSettings>(() => {
    if (!supported) return DEFAULT_ART_SETTINGS;
    return demo ? { ...SAMPLE_SETTINGS, ...sample } : { ...reported, ...pending };
  }, [demo, pending, reported, sample, supported]);

  // The board has it: from here on its report counts, also when another phone changes it.
  useEffect(() => {
    if (pending && (Object.keys(pending) as (keyof ArtSettings)[]).every((key) => pending[key] === reported[key])) setPending(device.id, null);
  }, [device.id, pending, reported, setPending]);

  const { artCaps, id, isLive, logicalToday } = device;
  const done = isTodayDone(device);
  const setRun = useBoardArtStore((state) => state.setRun);
  const save = useCallback(
    (change: Partial<ArtSettings>) => {
      // Once today is done a new choice shows at once, on the board and here.
      const run = useBoardArtStore.getState().runs[id];
      if ((demo || isLive) && done && (change.show !== undefined || (change.minutes !== undefined && run))) {
        const next = artRun({ ...settings, ...change }, logicalToday, null, Date.now());
        // Another length only: a story goes on where it is.
        setRun(id, next && run && change.show === undefined ? { ...next, storyAt: run.storyAt ?? run.startedAt } : next);
      }
      if (demo) {
        saveSample(id, change);
        return;
      }
      if (!artCaps) return;
      setPending(id, { ...useBoardArtStore.getState().pending[id], ...change });
      void inOrder(id, () => sendBoardArtFromApp(id, artChoice(change, pieceFor({ ...settings, show: "piece", ...change }, logicalToday)))).then(
        () => {
          if (!isLive) {
            showToast("Your board gets this when it’s back online");
            return;
          }
          const sent = useBoardArtStore.getState().pending[id];
          setTimeout(() => {
            if (!sent || useBoardArtStore.getState().pending[id] !== sent) return;
            setPending(id, null);
            showToast("Your board didn’t take that. Try again.", "error");
          }, CONFIRM_MS);
        },
        () => {
          setPending(id, null);
          showToast("That didn’t reach your board. Try again.", "error");
        },
      );
    },
    [artCaps, demo, done, id, isLive, logicalToday, saveSample, setPending, setRun, settings],
  );
  return { demo, done, save, settings, supported };
}

const isTodayDone = (device: AddOneDevice) => Boolean(device.days[device.today.weekIndex]?.[device.today.dayIndex]);

/** What a board plays with this choice. */
function artRun(settings: ArtSettings, localDate: string, animation: number | null, startedAt: number, checkIn = false) {
  const piece = pieceFor(settings, localDate);
  return startRun({ ...settings, animation, checkIn, data: piece?.data ?? null, now: startedAt, title: artTitle(settings) });
}

const lines = new Map<string, Promise<unknown>>();
/** One after the other for each board: the last tap has to arrive last. */
function inOrder<T>(deviceId: string, send: () => Promise<T>) {
  const next = (lines.get(deviceId) ?? Promise.resolve()).then(send, send);
  lines.set(deviceId, next.catch(() => undefined));
  return next;
}

/** What this account drew on this phone. The next one to sign in here doesn't see it. */
export function useDrawings() {
  const { mode, user } = useAuth();
  const owner = (mode === "demo" ? null : user?.id) ?? "sample";
  const drawings = useBoardArtStore((state) => drawingsOf(state.drawings, owner));
  const { removeDrawing, saveDrawing } = useBoardArtStore.getState();
  return {
    drawings,
    removeDrawing: (id: string) => removeDrawing(owner, id),
    saveDrawing: (drawing: Drawing, replaces: string | null) => saveDrawing(owner, drawing, replaces),
  };
}

/**
 * Drawings live in the app they were made in: another phone, a browser or the beta app has its own.
 * The one the board holds, else the last one it was sent, comes back from there.
 */
export function useDrawingFromBoard(device: AddOneDevice) {
  const { mode, user } = useAuth();
  const { artCaps, id } = device;
  const shown = device.art?.settings.show === "piece" ? device.art.settings.piece : null;
  const held = isDrawingId(shown) ? shown : null;
  const owner = mode === "demo" ? null : user?.id;
  useEffect(() => {
    if (!owner || !artCaps) return;
    let left = false;
    const missing = (piece: string) => {
      const { drawings, gone } = useBoardArtStore.getState();
      return useBoardArtStore.persist.hasHydrated() && !gone.includes(piece) && !drawingsOf(drawings, owner).some((one) => one.id === piece);
    };
    if (held && !missing(held)) return;
    fetchSentDrawing(id, owner, held).then(
      (sent) => {
        if (left || !sent || !missing(sent.piece)) return;
        const { drawings, saveDrawing } = useBoardArtStore.getState();
        const drawing = readDrawing(sent.piece, nextDrawingName(drawingsOf(drawings, owner)), sent.data);
        if (drawing) saveDrawing(owner, drawing, null);
      },
      () => undefined, // the page says that the board has a drawing from elsewhere
    );
    return () => {
      left = true;
    };
  }, [artCaps, held, id, owner]);
}

/** A piece from the collection, or a drawing made on this phone. */
function findPiece(id: string | null): ArtPicture | null {
  const drawing = isDrawingId(id) && Object.values(useBoardArtStore.getState().drawings).flatMap((some) => some ?? []).find((one) => one.id === id);
  return drawing ? { data: drawingData(drawing.lights, drawing.colors), id: drawing.id, name: drawing.name } : pieceById(id);
}

export function pieceFor(settings: ArtSettings, localDate: string): ArtPicture | null {
  if (settings.show !== "piece") return null;
  return settings.piece === DAILY_PIECE ? pieceOfDay(localDate) : findPiece(settings.piece);
}

export function artTitle(settings: ArtSettings) {
  if (settings.show === "off") return "Off";
  if (settings.show === "clock") return "Clock";
  if (settings.show === "number") return "Days lit";
  return settings.piece === DAILY_PIECE ? "New every day" : findPiece(settings.piece)?.name ?? (isDrawingId(settings.piece) ? "A drawing" : "Earlier art");
}

/** What a run needs to know about its board. */
export function useArtScene(device: AddOneDevice): ArtScene {
  return useMemo(() => {
    const today = getTodayHighlight(device);
    const palette = getMergedPalette(device.paletteId, device.customPalette);
    const habit = habitFrame(buildBoardCells(device), palette);
    return {
      after: withLight(habit, today, palette.dayOn),
      before: withLight(habit, today, null),
      clock: deviceClock(device.timezone),
      colors: animationColors(palette, isSimpleBoard(device)),
      dayStart: Number(device.resetTime.slice(0, 2)) * 60 + Number(device.resetTime.slice(3, 5)) || 0,
      daysLit: device.recordedDaysTotal,
      habit,
      today: { col: today.col, row: today.row },
    };
  }, [device]);
}

/** Follows a run: the phase it is in, and the picture for any moment. Over: null. */
export function useArtRun(run: ArtRun | null | undefined, scene: ArtScene): { daysLight: (now: number) => number; draw: (now: number) => ReturnType<typeof runFrame>; phase: ArtPhase; run: ArtRun } | null {
  const [, setTick] = useState(0);
  const phase = run ? phaseAt(run, Date.now()).phase : "over";
  useEffect(() => {
    if (!run || phase === "over") return;
    const timer = setTimeout(() => setTick((tick) => tick + 1), Math.max(20, endOf(run, phase) - Date.now() + 10));
    return () => clearTimeout(timer);
  }, [phase, run]);
  const draw = useCallback((now: number) => (run ? runFrame(run, scene, now) : scene.habit), [run, scene]);
  const daysLight = useCallback((now: number) => (run ? daysLightAt(run, now) : 1), [run]);
  return run && phase !== "over" ? { daysLight, draw, phase, run } : null;
}

/** Shows something on the board for a moment. It keeps its own choice, and its art comes back after it. */
export function useTryOnBoard(device: AddOneDevice) {
  const { demo, settings, supported } = useBoardArt(device);
  const { id, logicalToday } = device;
  const reachable = !demo && supported && device.isLive;
  const tryOut = useCallback(
    (change: Partial<ArtSettings>, animation: number | null, drawn?: ArtPicture) => {
      const { hour12, piece: _, show } = { ...settings, ...change };
      const piece = drawn ?? pieceFor({ ...settings, ...change }, logicalToday);
      const trial = { day: animation === null ? NO_ANIMATION : animation + 1, hour12, show, ...(piece ? { piece: piece.id } : {}) };
      return inOrder(id, () => sendBoardArtFromApp(id, { ...artChoice(trial, piece), try: true }));
    },
    [id, logicalToday, settings],
  );
  return { demo, reachable, tryOut };
}

/** The art on the board at this moment, and ending it as a press on the board does. */
export function useArtNow(device: AddOneDevice) {
  const { demo, done, settings } = useBoardArt(device);
  const stored = useBoardArtStore((state) => state.runs[device.id]);
  const setRun = useBoardArtStore((state) => state.setRun);
  const { id, isLive, lastSnapshotAt, logicalToday } = device;
  const playingSeconds = device.art?.playingSeconds ?? null;
  const run = useMemo(() => {
    if (!done || (!demo && !isLive)) return null;
    const reportedAt = Date.parse(lastSnapshotAt ?? "");
    // A newer report that nothing plays: a press on the board ended it.
    if (stored) return !demo && playingSeconds === null && reportedAt > stored.startedAt + CLOCKS_APART_MS ? null : stored;
    if (playingSeconds === null || Number.isNaN(reportedAt)) return null;
    // Its celebration isn't reported, so this is ahead of the board by that much; the board's own report ends it.
    return artRun(settings, logicalToday, null, reportedAt - playingSeconds * 1000, true);
  }, [demo, done, isLive, lastSnapshotAt, logicalToday, playingSeconds, settings, stored]);
  const end = useCallback(() => {
    setRun(id, null);
    if (!demo) void inOrder(id, () => sendBoardArtFromApp(id, { stop: true })).catch(() => showToast("That didn’t reach your board. Try again.", "error"));
  }, [demo, id, setRun]);
  return { end, run: run && run.artMs > 0 ? run : null };
}

const sentDaily = new Map<string, string>();

/**
 * Shows on Home what the board does when today is marked done, in the app or at the board: it does
 * it by itself, and this plays the same beside it. Taking the day back, or a new day, ends it.
 */
export function useArtAfterCheckIn(device: AddOneDevice, cells: PixelCellState[][]) {
  const { demo, done, settings, supported } = useBoardArt(device);
  const setRun = useBoardArtStore((state) => state.setRun);
  const { id, logicalToday } = device;
  const playingSeconds = device.art?.playingSeconds ?? null;
  const before = useRef({ cells, date: logicalToday, done, playingSeconds });
  useEffect(() => {
    const last = before.current;
    before.current = { cells, date: logicalToday, done, playingSeconds };
    if (!supported) return;
    if (last.date !== logicalToday || (last.done && !done)) {
      setRun(id, null); // the board does so by itself
      return;
    }
    const current = useBoardArtStore.getState().runs[id];
    // The board is back to its days, for example after a press on it.
    if (last.playingSeconds !== null && playingSeconds === null && current) {
      setRun(id, null);
      return;
    }
    if (last.done || !done) return;
    // Home can have this board on screen twice: the second one leaves the run as it is.
    if (current && phaseAt(current, Date.now()).phase !== "over") return;
    const start = checkInStart({
      inApp: demo || Boolean(useAppUiStore.getState().todayToggleSessionByDevice[id]),
      now: Date.now(),
      playingSeconds,
      reportedAt: device.lastSnapshotAt,
    });
    if (!start) return;
    const animation = animationFor(settings, levelOf(last.cells, cells, isSimpleBoard(device)), logicalToday);
    setRun(id, artRun(start.art ? settings : { ...settings, show: "off" }, logicalToday, animation, start.startedAt, true));
  }, [cells, demo, device, done, id, logicalToday, playingSeconds, setRun, settings, supported]);

  // "Another one every day" on a real board: it holds one piece, so the next one goes there once today is done.
  const held = device.art?.settings;
  const next = nextDailyPiece(logicalToday, done);
  // Boards kept from the last time are "syncing" until the server answers: another phone may have chosen since.
  const known = device.isLive && device.syncState === "online";
  const due = !demo && known && supported && settings.piece === DAILY_PIECE && held?.show === "piece" && dailyPieceId(held.piece) !== null && dailyPieceId(held.piece) !== next.id;
  const nextId = next.id;
  const isDaily = settings.piece === DAILY_PIECE;
  useEffect(() => {
    // Another choice replaced it on the board: "every day" again later starts anew.
    if (!isDaily) sentDaily.delete(id);
  }, [id, isDaily]);
  useEffect(() => {
    if (!due || sentDaily.get(id) === nextId) return;
    sentDaily.set(id, nextId);
    void inOrder(id, () => sendBoardArtFromApp(id, artChoice({ piece: DAILY_PIECE }, pieceById(nextId)))).catch(() => sentDaily.delete(id));
  }, [due, id, nextId]);
}
