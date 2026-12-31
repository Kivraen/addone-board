import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/hooks/use-auth";
import {
  DEFAULT_ART_SETTINGS,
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
import { earlierName, pieceById, type ArtPicture } from "@/lib/board-art/collection";
import { drawingData, isDrawingId, nextDrawingName, readDrawing, type Drawing } from "@/lib/board-art/drawing";
import { isMix, membersOf, sameMember } from "@/lib/board-art/mix";
import { artChoice, heldMix, nextPiece, pieceOn } from "@/lib/board-art/send";
import { deviceClock } from "@/lib/device-timezone";
import { say, sayProblem } from "@/lib/said";
import { fetchSentDrawing, sendBoardArtFromApp } from "@/lib/supabase/addone-repository";
import { buildBoardCells, getMergedPalette, getTodayHighlight, isSimpleBoard } from "@/lib/board";
import { useAppUiStore } from "@/store/app-ui-store";
import { drawingsOf, useBoardArtStore } from "@/store/board-art-store";
import type { AddOneDevice, PixelCellState } from "@/types/addone";

/** The sample board shows from the first press what it can do. */
const SAMPLE_SETTINGS: ArtSettings = { ...DEFAULT_ART_SETTINGS, piece: "starry-2", show: "piece" };

/** A connected board reports a new choice within seconds. */
const CONFIRM_MS = 45_000;

/** The board's clock and the phone's may differ by this much. */
const CLOCKS_APART_MS = 3000;

const ownerOf = (mode: string, userId: string | undefined) => (mode === "demo" ? null : userId) ?? "sample";

/** The pieces that take turns on this board, or took turns before it was set to something else. Null: none chosen yet. */
export function useCollection(device: AddOneDevice): string | null {
  const { mode, user } = useAuth();
  const { settings } = useBoardArt(device);
  const kept = useBoardArtStore((state) => state.collections[ownerOf(mode, user?.id)]?.[device.id]);
  const mix = isMix(settings.piece) ? settings.piece : (kept ?? null);
  // Only drawings, and all deleted: nothing is left of it.
  return artMembers(mix).length > 0 ? mix : null;
}

/** What this board does after a check-in, and changing it. */
export function useBoardArt(device: AddOneDevice) {
  const { mode, user } = useAuth();
  const owner = ownerOf(mode, user?.id);
  const sample = useBoardArtStore((state) => state.sampleSettings[device.id]);
  const pending = useBoardArtStore((state) => state.pending[device.id]);
  const saveSample = useBoardArtStore((state) => state.saveSample);
  const setPending = useBoardArtStore((state) => state.setPending);
  const demo = mode === "demo";
  const supported = (device.artCaps ?? 0) >= 1;
  const reported = useMemo<ArtSettings>(() => {
    const { settings } = device.art ?? { settings: DEFAULT_ART_SETTINGS };
    return { ...settings, piece: heldMix(settings.piece)?.mix ?? settings.piece };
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
      const mix = [change.piece ?? null, settings.piece].find(isMix);
      if (mix && change.piece !== undefined) useBoardArtStore.getState().keepCollection(owner, id, mix);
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
            say(`art ${id}`, "Your board gets this when it’s back online.");
            return;
          }
          const sent = useBoardArtStore.getState().pending[id];
          setTimeout(() => {
            if (!sent || useBoardArtStore.getState().pending[id] !== sent) return;
            setPending(id, null);
            sayProblem(`art ${id}`, "Your board didn’t take that. Try again.");
          }, CONFIRM_MS);
        },
        () => {
          setPending(id, null);
          sayProblem(`art ${id}`, "That didn’t reach your board. Try again.");
        },
      );
    },
    [artCaps, demo, done, id, isLive, logicalToday, owner, saveSample, setPending, setRun, settings],
  );
  return { demo, done, save, settings, supported };
}

const isTodayDone = (device: AddOneDevice) => Boolean(device.days[device.today.weekIndex]?.[device.today.dayIndex]);

/** What a board plays with this choice. */
function artRun(settings: ArtSettings, localDate: string, animation: number | null, startedAt: number, checkIn = false) {
  const piece = pieceFor(settings, localDate);
  return startRun({ ...settings, animation, checkIn, data: piece?.data ?? null, now: startedAt, title: piece?.name ?? artTitle(settings) });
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
  const owner = ownerOf(mode, user?.id);
  const drawings = useBoardArtStore((state) => drawingsOf(state.drawings, owner));
  const recentColors = useBoardArtStore((state) => state.ownColors[owner]);
  const { removeDrawing, saveDrawing, setOwnColors } = useBoardArtStore.getState();
  return {
    drawings,
    keepColors: (colors: readonly string[]) => setOwnColors(owner, colors),
    recentColors,
    removeDrawing: (id: string) => removeDrawing(owner, id),
    saveDrawing: (drawing: Drawing, replaces: string | null) => saveDrawing(owner, drawing, replaces),
  };
}

/**
 * Drawings live in the app they were made in: another phone or a browser has its own.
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
  const drawn = isDrawingId(id) ? Object.values(useBoardArtStore.getState().drawings).flatMap((some) => some ?? []) : [];
  // Among several it goes by the end of its id.
  const drawing = drawn.find((one) => one.id === id) ?? (id && id.length === 7 ? drawn.find((one) => sameMember(one.id, id)) : undefined);
  return drawing ? { data: drawingData(drawing.lights, drawing.colors), id: drawing.id, name: drawing.name } : pieceById(id);
}

/** A drawing that was deleted here has no turn any more. */
const isGone = (id: string) => isDrawingId(id) && useBoardArtStore.getState().gone.some((one) => sameMember(one, id)) && !findPiece(id);

/** The pieces and drawings of a choice, each under its own id. */
export const artMembers = (piece: string | null) => membersOf(piece).filter((id) => !isGone(id) && !id.startsWith("#")).map((id) => findPiece(id)?.id ?? id);

/** The same as pictures, without what this phone doesn't have. */
export const artPieces = (piece: string | null) => artMembers(piece).flatMap((id) => findPiece(id) ?? []);

export function pieceFor(settings: ArtSettings, localDate: string): ArtPicture | null {
  const { piece, show } = settings;
  if (show !== "piece") return null;
  if (!piece || !isMix(piece)) return findPiece(piece);
  // A drawing from another phone can't be shown or sent from here: then one of the others.
  return findPiece(pieceOn(piece, localDate, isGone)) ?? findPiece(pieceOn(piece, localDate, (id) => !findPiece(id)));
}

export function artTitle(settings: ArtSettings) {
  if (settings.show === "off") return "Off";
  if (settings.show === "clock") return "Clock";
  if (settings.show === "number") return "Days lit";
  if (isMix(settings.piece)) return artMembers(settings.piece).length > 0 ? "My collection" : "Deleted drawings";
  return findPiece(settings.piece)?.name ?? earlierName(settings.piece)?.split(",")[0] ?? (isDrawingId(settings.piece) ? "A drawing" : "Earlier art");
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
    if (!demo) void inOrder(id, () => sendBoardArtFromApp(id, { stop: true })).catch(() => sayProblem(`art ${id}`, "That didn’t reach your board. Try again."));
  }, [demo, id, setRun]);
  return { end, run: run && run.artMs > 0 ? run : null };
}

const sentDaily = new Map<string, { mix: string | null; piece: string }>();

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
    const session = useAppUiStore.getState().todayToggleSessionByDevice[id];
    // An Undo that didn't get through: the day comes back, nobody checked in.
    if (session?.phase === "reverting") return;
    // Home can have this board on screen twice: the second one leaves the run as it is.
    if (current && phaseAt(current, Date.now()).phase !== "over") return;
    const start = checkInStart({
      inApp: demo || Boolean(session),
      now: Date.now(),
      playingSeconds,
      reportedAt: device.lastSnapshotAt,
    });
    if (!start) return;
    const animation = animationFor(settings, levelOf(last.cells, cells, isSimpleBoard(device)), logicalToday, device.artCaps ?? 0, device.recordedDaysTotal);
    setRun(id, artRun(start.art ? settings : { ...settings, show: "off" }, logicalToday, animation, start.startedAt, true));
  }, [cells, demo, device, done, id, logicalToday, playingSeconds, setRun, settings, supported]);

  // Several on a real board: it holds one piece, so the next one goes there once today is done.
  const held = device.art?.settings;
  const heldNow = heldMix(held?.piece ?? null);
  const mix = isMix(settings.piece) ? settings.piece : null;
  // One that this phone doesn't have stays for the phone it was drawn on.
  const nextId = mix ? (findPiece(nextPiece(mix, logicalToday, done, isGone))?.id ?? null) : null;
  // Boards kept from the last time are "syncing" until the server answers: another phone may have chosen since.
  const known = device.isLive && device.syncState === "online";
  const due = !demo && known && supported && nextId !== null && held?.show === "piece" && heldNow?.mix === mix && !(heldNow.held && sameMember(heldNow.held, nextId));
  useEffect(() => {
    // Another choice replaced it on the board: the same ones again later start anew.
    if (sentDaily.get(id)?.mix !== mix) sentDaily.delete(id);
  }, [id, mix]);
  useEffect(() => {
    if (!due || !nextId || sentDaily.get(id)?.piece === nextId) return;
    sentDaily.set(id, { mix, piece: nextId });
    void inOrder(id, () => sendBoardArtFromApp(id, artChoice({ piece: mix }, findPiece(nextId)))).catch(() => sentDaily.delete(id));
  }, [due, id, mix, nextId]);
}
