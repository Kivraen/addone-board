import { createElement, useLayoutEffect, useRef } from "react";
import { View } from "react-native";

import { BoardPhoto } from "@/components/board/board-photo";
import { DARK_CELLS, DARK_PALETTE } from "@/lib/board-art/dark-board";
import type { Frame } from "@/lib/board-art/draw";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightShape } from "@/lib/board-photo";
import type { BoardLightsProps, BoardWithLightsProps } from "./board-lights";

const FRAME_MS = 1000 / 30;
let shapes: { body: Path2D; core: Path2D }[] | null = null;

function paint(canvas: HTMLCanvasElement, frame: Frame) {
  const pen = canvas.getContext("2d");
  if (!pen) return;
  shapes ??= Array.from({ length: 168 }, (_, i) => {
    const { body, core } = lightShape(Math.floor(i / 21), i % 21);
    return { body: new Path2D(body), core: new Path2D(core) };
  });
  pen.setTransform(1, 0, 0, 1, 0, 0);
  pen.clearRect(0, 0, canvas.width, canvas.height);
  const scale = canvas.width / BOARD_PHOTO_WIDTH;
  pen.setTransform(scale, 0, 0, scale, 0, 0);
  pen.lineJoin = "round";
  const glows = scale > 0.6;
  for (let i = 0; i < 168; i += 1) {
    const r = frame[i * 3];
    const g = frame[i * 3 + 1];
    const b = frame[i * 3 + 2];
    const strongest = Math.max(r, g, b);
    if (strongest < 8) continue;
    const { body, core } = shapes[i];
    pen.strokeStyle = pen.fillStyle = `rgb(${r},${g},${b})`;
    if (glows) {
      pen.globalAlpha = 0.07;
      pen.lineWidth = 26;
      pen.stroke(body);
    }
    pen.globalAlpha = 0.16;
    pen.lineWidth = 10;
    pen.stroke(body);
    pen.globalAlpha = 0.92;
    pen.fill(body);
    pen.globalAlpha = 0.24 * (strongest / 255);
    pen.fillStyle = "#fff";
    pen.fill(core);
  }
  pen.globalAlpha = 1;
}

/** The lights alone. They are drawn only while they are on screen. */
function Canvas({ draw, moving = true, still }: Omit<BoardLightsProps, "reflection">) {
  const ref = useRef<HTMLCanvasElement>(null);
  const shown = useRef<number | null>(null);
  // Before the browser shows the page: the days under it are dark already.
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let request = 0;
    let last = 0;
    let visible = false;
    const show = () => {
      const now = moving ? Date.now() : (still ?? shown.current ?? Date.now());
      shown.current = now;
      paint(canvas, draw(now));
    };
    const step = (time: number) => {
      request = requestAnimationFrame(step);
      if (time - last < FRAME_MS - 2) return;
      last = time;
      show();
    };
    const resize = () => {
      const width = Math.round(canvas.clientWidth * Math.min(2, window.devicePixelRatio || 1));
      if (width === 0 || width === canvas.width) return;
      canvas.width = width;
      canvas.height = Math.round((width * BOARD_PHOTO_HEIGHT) / BOARD_PHOTO_WIDTH);
      show();
    };
    const fit = new ResizeObserver(resize);
    fit.observe(canvas);
    resize();
    show();
    const seen = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting === visible) return;
      visible = entry.isIntersecting;
      cancelAnimationFrame(request);
      if (visible && moving) request = requestAnimationFrame(step);
    });
    seen.observe(canvas);
    return () => {
      cancelAnimationFrame(request);
      fit.disconnect();
      seen.disconnect();
    };
  }, [draw, moving, still]);
  return createElement("canvas", {
    "aria-hidden": true,
    ref,
    style: { aspectRatio: `${BOARD_PHOTO_WIDTH} / ${BOARD_PHOTO_HEIGHT}`, left: 0, position: "absolute", top: 0, width: "100%" },
  });
}

export function BoardWithLights({ art, cells, moving, palette, reflection = false }: BoardWithLightsProps) {
  return (
    <View pointerEvents="none">
      <BoardPhoto cells={art ? DARK_CELLS : cells} palette={art ? DARK_PALETTE : palette} reflection={reflection} />
      {art ? <Canvas draw={art} moving={moving} /> : null}
    </View>
  );
}

/** The real board with any picture on it. */
export function BoardLights({ reflection = false, ...lights }: BoardLightsProps) {
  return (
    <View pointerEvents="none">
      <BoardPhoto cells={DARK_CELLS} palette={DARK_PALETTE} reflection={reflection} />
      <Canvas {...lights} />
    </View>
  );
}

/** Browsers have no live board to lay lights over. */
export const Lights = (_: Omit<BoardLightsProps, "reflection">) => null;
