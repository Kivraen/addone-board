// The board on the page: the picture the app uses (assets/board), with one
// light drawn over each of its 168 sockets. Lights fade, so a step flows into
// the next one. What is lit comes from boardPicture in page-rules.ts.

import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightCentre } from "../../../lib/board-photo";
import { BOARD_COLUMNS, BOARD_ROWS, LED_RGB } from "./page-rules";
import type { BoardPicture, LedColor } from "./page-rules";

const SVG = "http://www.w3.org/2000/svg";
const LIGHT = 29;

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

export function createBoardView(): BoardView {
  const element = document.createElement("div");
  element.className = "board";
  element.setAttribute("aria-hidden", "true");
  const photo = document.createElement("img");
  photo.src = "./board-front.webp";
  photo.alt = "";
  photo.width = BOARD_PHOTO_WIDTH;
  photo.height = BOARD_PHOTO_HEIGHT;

  const lights: SVGElement[] = [];
  for (let row = 0; row < BOARD_ROWS; row += 1) for (let col = 0; col < BOARD_COLUMNS; col += 1) lights.push(light(row, col));
  element.append(photo, svg("svg", { viewBox: `0 0 ${BOARD_PHOTO_WIDTH} ${BOARD_PHOTO_HEIGHT}` }, ...lights));

  const draw = (picture: BoardPicture) => {
    element.dataset.motion = picture.motion ?? "";
    const wanted = new Map(picture.pixels.map((pixel, order) => [pixel.row * BOARD_COLUMNS + pixel.col, { order, pixel }]));
    lights.forEach((cell, index) => {
      const lit = wanted.get(index);
      cell.classList.toggle("on", Boolean(lit));
      cell.classList.toggle("pulse", lit?.pixel.pulse === true);
      // An unlit light keeps its colour while it fades out.
      if (!lit) {
        cell.style.opacity = "";
        return;
      }
      const { color } = lit.pixel;
      cell.style.color = color.startsWith("#") ? color : LED_RGB[color as LedColor];
      // An eye sees a light at half its power as much brighter than half.
      cell.style.opacity = lit.pixel.level === undefined ? "" : String((lit.pixel.level / 255) ** 0.45);
      cell.style.setProperty("--turn", String(lit.order));
    });
  };

  return {
    draw,
    element,
  };
}
