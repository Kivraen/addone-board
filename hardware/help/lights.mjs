// What the lights of a board show, as small pictures for the help in faults.mjs.
// Rows and columns count from 0 at the top left, seen from the front, as in firmware/src/board_renderer.cpp.
// tests/board-help.test.mjs compares these with the firmware, so change the firmware first.

export const ROWS = 8, COLS = 21;
const rgb = (r, g, b) => [r, g, b];
const BLUE = rgb(70, 146, 255), HELD = rgb(70, 146, 255), TURQUOISE = rgb(60, 214, 215), GREEN = rgb(120, 224, 138), RED = rgb(255, 0, 0);
const ORANGE = rgb(228, 110, 88), AMBER = rgb(199, 144, 74), ONLINE = rgb(143, 211, 106), WHITE = rgb(246, 249, 255);
const DAY = rgb(255, 255, 255), REACHED = rgb(77, 255, 0), MISSED = rgb(255, 74, 44);

export const TICK = [[4, 9], [5, 10], [4, 11], [3, 12]];
export const START_COLOURS = [rgb(255, 50, 150), rgb(50, 255, 200), rgb(200, 255, 50), rgb(255, 150, 50)];
export const DIGITS = ["111101101101111", "010110010010111", "111001111100111", "111001111001111", "101101111001001", "111100111001111", "111100111101111", "111001001001001", "111101111101111", "111101111001111"];

const paint = (cells, colour) => cells.map(([row, col]) => ({ row, col, colour }));
const MIDDLE = [[4, 10]], CORNERS = [[0, 0], [0, 20], [7, 0], [7, 20]];
const start = TICK.map(([row, col], i) => ({ row, col, colour: START_COLOURS[i] }));
const mark = (sign) => [...paint([[1, 10], [2, 10], [3, 10], [4, 10], [6, 10], [4, 9], [4, 11]], ORANGE), ...paint([[1, 15], [2, 14], [2, 16], [3, 13], [3, 17], [4, 15]], sign)];
const code = (text) => [...text].flatMap((digit, i) => [...DIGITS[digit]].flatMap((on, at) => (on === "1" ? paint([[1 + Math.floor(at / 3), 1 + i * 4 + (at % 3)]], WHITE) : [])));
const edge = Array.from({ length: ROWS * COLS }, (_, i) => [Math.floor(i / COLS), i % COLS]).filter(([row, col]) => row === 0 || row === ROWS - 1 || col === 0 || col === COLS - 1);
// Made-up weeks in Goal mode: seven days from the top, and the week's own light at the bottom.
const weeks = Array.from({ length: COLS }, (_, col) => {
  const days = Array.from({ length: col === 0 ? 3 : 7 }, (_, row) => row).filter((row) => (row * 5 + col * 3 + (col % 4)) % 7 < 4 - (col % 5 === 3 ? 3 : 0));
  return [...paint(days.map((row) => [row, col]), DAY), ...(col > 0 ? paint([[7, col]], days.length >= 3 ? REACHED : MISSED) : [])];
}).flat();

/** Which light of the strip sits at this place: down the first column, up the second. */
export const lightAt = (row, col) => col * ROWS + (col % 2 === 0 ? row : ROWS - 1 - row);

// What a fault in the panel does to any picture.
export const FAULTS = {
  turned: (cell) => ({ ...cell, row: ROWS - 1 - cell.row, col: COLS - 1 - cell.col }),
  fromBottom: (cell) => ({ ...cell, row: ROWS - 1 - cell.row }),
  fromBottomTurned: (cell) => ({ ...cell, col: COLS - 1 - cell.col }),
  sameWay: (cell) => ({ ...cell, row: cell.col % 2 === 0 ? cell.row : ROWS - 1 - cell.row }),
  swapped: (cell) => ({ ...cell, colour: rgb(cell.colour[1], cell.colour[0], cell.colour[2]) }),
};
export const brokenAt = (light) => (cell) => (lightAt(cell.row, cell.col) < light ? cell : null);
const withFault = (cells, fault) => cells.map(fault).filter(Boolean);

// name: [the lights, what the picture shows in words]
export const PICTURES = {
  start: [start, "Four lights in the middle, like a small tick: pink, mint, lime and, higher up on the right, orange"],
  "start-turned": [withFault(start, FAULTS.turned), "The tick upside down, with the pink light on the right and orange low on the left"],
  "start-bottom": [withFault(start, FAULTS.fromBottom), "The tick upside down, with the pink light still on the left and orange low on the right"],
  "start-mirrored": [withFault(start, FAULTS.fromBottomTurned), "The tick the right way up but mirrored: pink on the right, orange high on the left"],
  "start-scattered": [withFault(start, FAULTS.sameWay), "The tick in pieces: pink, lime and orange in one row, and mint alone two rows lower"],
  "start-swapped": [withFault(start, FAULTS.swapped), "The tick in the right place with wrong colours: green, pink, amber and lime"],
  days: [weeks, "Weeks of days in white, one column a week, with a green or red-orange light under each finished week"],
  "days-cut": [withFault(weeks, brokenAt(59)), "The same weeks, but from the middle of the eighth column on, everything to the right is dark"],
  "mark-amber": [mark(AMBER), "An orange exclamation mark in the middle, and a small amber Wi-Fi sign to its right"],
  "mark-green": [mark(ONLINE), "An orange exclamation mark in the middle, and a small green Wi-Fi sign to its right"],
  waiting: [[...paint(MIDDLE, BLUE), ...paint(CORNERS, TURQUOISE)], "One blue light in the middle and a turquoise light in each corner"],
  blue: [paint(MIDDLE, BLUE), "One blue light in the middle"],
  green: [paint(MIDDLE, GREEN), "One green light in the middle"],
  red: [paint(MIDDLE, RED), "One red light in the middle"],
  "tick-blue": [paint(TICK, HELD), "The tick with all four lights blue"],
  "tick-red": [paint(TICK, RED), "The tick with all four lights red"],
  frame: [paint(edge, RED), "A red frame around the whole board"],
  code: [code("40718"), "Five white digits across the board"],
  cross: [paint(Array.from({ length: 5 }, (_, i) => [[1 + i, 8 + i], ...(i === 2 ? [] : [[1 + i, 12 - i]])]).flat(), ORANGE), "An orange X in the middle"],
  flicker: [weeks.map((cell, i) => (i % 4 === 1 ? { ...cell, colour: START_COLOURS[i % 3] } : i % 5 === 2 ? { ...cell, row: (cell.row + 3) % ROWS } : cell)), "Weeks of days with wrong lights and random colours between them"],
  dark: [[], "All lights are dark"],
};

/** One picture as an SVG file. */
export function draw(name) {
  const [cells, words] = PICTURES[name];
  const byColour = Map.groupBy(cells, ({ colour }) => `#${colour.map((part) => part.toString(16).padStart(2, "0")).join("")}`);
  const at = ({ row, col }) => `M${13 + col * 10} ${13 + row * 10}h7v7h-7z`;
  const off = Array.from({ length: ROWS * COLS }, (_, i) => at({ row: Math.floor(i / COLS), col: i % COLS })).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 233 103" width="466" height="206" role="img"><title>${words}</title><rect x=".75" y=".75" width="231.5" height="101.5" rx="9" fill="#0b0c0e" stroke="#4a4d52" stroke-width="1.5"/><path fill="#24272b" d="${off}"/>${[...byColour].map(([colour, lit]) => `<path fill="${colour}" d="${lit.map(at).join("")}"/>`).join("")}</svg>\n`;
}
