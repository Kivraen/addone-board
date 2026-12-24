// What only a browser needs to be told; the iPhone reads these from other props or not at all.

const isWeb = process.env.EXPO_OS === "web";

/** A heading inside a page. Without it a browser takes every heading for the page's title. */
export const SECTION_HEADING = isWeb ? ({ "aria-level": 2 } as object) : null;

/** Of a grid of lights, the one an arrow key leads to. Null when the key is not for the grid. */
export function gridStep(key: string, row: number, col: number, rows: number, cols: number): { row: number; col: number } | null {
  const inside = (value: number, count: number) => Math.min(count - 1, Math.max(0, value));
  switch (key) {
    case "ArrowLeft":
      return { col: inside(col - 1, cols), row };
    case "ArrowRight":
      return { col: inside(col + 1, cols), row };
    case "ArrowUp":
      return { col, row: inside(row - 1, rows) };
    case "ArrowDown":
      return { col, row: inside(row + 1, rows) };
    case "Home":
      return { col: 0, row };
    case "End":
      return { col: cols - 1, row };
    default:
      return null;
  }
}

/** The value a key gives a slider, as in a browser's own. Null when the key is not for it. */
export function sliderStep(key: string, value: number, min: number, max: number): number | null {
  const inside = (next: number) => Math.min(max, Math.max(min, next));
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return inside(value - 1);
    case "ArrowRight":
    case "ArrowUp":
      return inside(value + 1);
    case "PageDown":
      return inside(value - 10);
    case "PageUp":
      return inside(value + 10);
    case "Home":
      return min;
    case "End":
      return max;
    default:
      return null;
  }
}
