// The board on the page: the picture the app uses (assets/board), with one
// light drawn over each of its 168 sockets. Lights fade, so a step flows into
// the next one. What is lit comes from boardPicture in page-rules.ts.

import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightCentre } from "../../../lib/board-photo";
import { BOARD_COLUMNS, BOARD_ROWS, installPixels, LED_RGB } from "./page-rules";
import type { BoardPicture, LedColor } from "./page-rules";

const SVG = "http://www.w3.org/2000/svg";
const LIGHT = 29;
// How far down the lights of the bottom row reach on the table.
const FLOOR = 96;
const TICK_MS = 40;
// How long the lights take to the end once the install is over.
const RUN_OUT_MS = 1200;
// And how long the finished mark stays.
const MARK_MS = 700;

function svg(tag: string, attributes: Record<string, string | number>, ...children: Element[]): SVGElement {
  const element = document.createElementNS(SVG, tag) as SVGElement;
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  element.append(...children);
  return element;
}

function square(x: number, y: number, size: number, radius: number, cls: string) {
  return svg("rect", { class: cls, height: size, rx: radius, width: size, x: x - size / 2, y: y - size / 2 });
}

// The same light as components/board/board-photo.tsx.
function light(row: number, col: number) {
  const { x, y } = lightCentre(row, col);
  return svg(
    "g",
    { class: "light" },
    square(x, y, LIGHT + 26, 18, "halo"),
    square(x, y, LIGHT + 10, 10, "glow"),
    square(x, y, LIGHT, 5, "lit"),
    square(x, y, LIGHT - 11, 6, "core"),
  );
}

export interface BoardView {
  draw(picture: BoardPicture): void;
  element: HTMLElement;
}

// `onPaint` hears what the lights show now, for the words under them.
export function createBoardView(onPaint: (picture: BoardPicture) => void = () => undefined): BoardView {
  const element = document.createElement("div");
  element.className = "board";
  element.setAttribute("aria-hidden", "true");
  const photo = document.createElement("img");
  photo.src = "./board-front.webp";
  photo.alt = "";
  photo.width = BOARD_PHOTO_WIDTH;
  photo.height = BOARD_PHOTO_HEIGHT;

  const lights: SVGElement[] = [];
  const floor: SVGElement[] = [];
  for (let row = 0; row < BOARD_ROWS; row += 1) for (let col = 0; col < BOARD_COLUMNS; col += 1) lights.push(light(row, col));
  for (let col = 0; col < BOARD_COLUMNS; col += 1) {
    floor.push(svg("rect", { class: "floor", fill: "currentColor", height: 80, width: 32, x: lightCentre(BOARD_ROWS - 1, col).x - 16, y: BOARD_PHOTO_HEIGHT + 4 }));
  }
  const fade = svg(
    "linearGradient",
    { id: "fade", x1: 0, x2: 0, y1: 0, y2: 1 },
    svg("stop", { offset: 0, "stop-color": "#fff", "stop-opacity": 0.34 }),
    svg("stop", { offset: 1, "stop-color": "#fff", "stop-opacity": 0 }),
  );
  const mask = svg("mask", { id: "floor-mask", maskUnits: "userSpaceOnUse", height: FLOOR, width: BOARD_PHOTO_WIDTH, x: 0, y: BOARD_PHOTO_HEIGHT }, svg("rect", { fill: "url(#fade)", height: 80, width: BOARD_PHOTO_WIDTH, x: 0, y: BOARD_PHOTO_HEIGHT + 4 }));
  element.append(
    photo,
    svg("svg", { viewBox: `0 0 ${BOARD_PHOTO_WIDTH} ${BOARD_PHOTO_HEIGHT + FLOOR}` }, svg("defs", {}, fade, mask), svg("g", { mask: "url(#floor-mask)" }, ...floor), ...lights),
  );

  const paint = (picture: BoardPicture) => {
    onPaint(picture);
    element.dataset.motion = picture.motion ?? "";
    const wanted = new Map(picture.pixels.map((pixel, order) => [pixel.row * BOARD_COLUMNS + pixel.col, { order, pixel }]));
    lights.forEach((cell, index) => {
      const lit = wanted.get(index);
      const col = index % BOARD_COLUMNS;
      const spot = index >= (BOARD_ROWS - 1) * BOARD_COLUMNS ? floor[col] : null;
      for (const part of spot ? [cell, spot] : [cell]) {
        part.classList.toggle("on", Boolean(lit));
        part.classList.toggle("pulse", lit?.pixel.pulse === true);
        // An unlit light keeps its colour while it fades out.
        if (!lit) {
          part.style.opacity = "";
          continue;
        }
        const { color } = lit.pixel;
        part.style.color = color.startsWith("#") ? color : LED_RGB[color as LedColor];
        // An eye sees a light at half its power as much brighter than half.
        part.style.opacity = lit.pixel.level === undefined ? "" : String((lit.pixel.level / 255) ** 0.45);
        part.style.setProperty("--turn", String(picture.motion === "scan" ? col : lit.order));
      }
    });
  };

  // The install reports in jumps. The lights take as long for each as the last one
  // took to come, so they move evenly, and they run on to the end before the
  // board's own start takes over.
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let shown = 0;
  let pace = 0;
  let reportedAt = 0;
  let markSince = 0;
  let goal: number | null = null;
  let next: BoardPicture | null = null;
  let timer: number | undefined;
  const stop = () => {
    window.clearInterval(timer);
    timer = undefined;
    goal = null;
    next = null;
  };
  const tick = () => {
    if (goal === null) return;
    shown = Math.min(goal, shown + pace);
    paint({ by: "page", caption: "installing", motion: "install", pixels: installPixels(shown) });
    if (shown < 1) markSince = performance.now();
    if (shown < goal || !next || performance.now() - markSince < MARK_MS) return;
    const after = next;
    stop();
    paint(after);
  };

  return {
    draw(picture) {
      // A board that restarts fast is already a step further by then.
      const follows = goal !== null && (picture.motion === "start" || (next !== null && picture.by === "board"));
      if (still.matches || (picture.motion !== "install" && !follows)) {
        stop();
        paint(picture);
        return;
      }
      if (follows) {
        if (!next) pace = (1 - shown) / (RUN_OUT_MS / TICK_MS);
        next = picture;
        goal = 1;
        return;
      }
      const progress = picture.progress ?? 0;
      // A new install starts from the beginning.
      if (goal === null || progress < goal || next) {
        shown = progress;
        pace = 0;
        reportedAt = performance.now();
      } else if (progress > goal) {
        const waited = Math.min(3000, Math.max(200, performance.now() - reportedAt));
        pace = (progress - shown) / (waited / TICK_MS);
        reportedAt = performance.now();
      }
      goal = progress;
      next = null;
      timer ??= window.setInterval(tick, TICK_MS);
      if (pace === 0) tick();
    },
    element,
  };
}
