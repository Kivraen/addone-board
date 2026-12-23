// A small QR code writer for the last screen: text in, dark and light squares
// out. Only what that link needs: bytes, medium error correction, versions 1
// to 6 (up to 106 bytes). ISO/IEC 18004; no library, so the page loads nothing.

// Per version: data bytes in each block, check bytes in each block, blocks.
const VERSIONS = [
  [16, 10, 1],
  [28, 16, 1],
  [44, 26, 1],
  [32, 18, 2],
  [43, 24, 2],
  [27, 16, 4],
] as const;

const EXP = new Uint8Array(255);
const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power += 1) {
  EXP[power] = value;
  LOG[value] = power;
  value = (value << 1) ^ (value & 0x80 ? 0x11d : 0);
}
const times = (a: number, b: number) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

// Reed-Solomon check bytes for one block.
function checkBytes(data: Uint8Array, count: number): Uint8Array {
  let divisor = [1];
  for (let root = 0; root < count; root += 1) {
    const next = [...divisor, 0];
    divisor.forEach((value, index) => (next[index + 1] ^= times(value, EXP[root])));
    divisor = next;
  }
  const rest = new Uint8Array(data.length + count);
  rest.set(data);
  for (let at = 0; at < data.length; at += 1) {
    const lead = rest[at];
    divisor.forEach((value, index) => (rest[at + index] ^= times(value, lead)));
  }
  return rest.slice(data.length);
}

// Data and check bytes of all blocks, in the order they are drawn.
function codewords(text: Uint8Array, version: number): Uint8Array {
  const [dataLength, checkLength, blocks] = VERSIONS[version - 1];
  const data = new Uint8Array(dataLength * blocks);
  // Four bits "bytes", eight bits length, the bytes, four bits "end".
  data[0] = 0x40 | (text.length >> 4);
  data[1] = (text.length << 4) & 0xff;
  text.forEach((byte, index) => {
    data[index + 1] |= byte >> 4;
    data[index + 2] = (byte << 4) & 0xff;
  });
  for (let at = text.length + 2, even = true; at < data.length; at += 1, even = !even) data[at] = even ? 0xec : 0x11;

  const parts = Array.from({ length: blocks }, (_, index) => data.slice(index * dataLength, (index + 1) * dataLength));
  const checks = parts.map((part) => checkBytes(part, checkLength));
  const out: number[] = [];
  for (let at = 0; at < dataLength; at += 1) for (const part of parts) out.push(part[at]);
  for (let at = 0; at < checkLength; at += 1) for (const check of checks) out.push(check[at]);
  return Uint8Array.from(out);
}

const MASKS: ((row: number, column: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

// How hard a pattern is to read: long runs, 2x2 squares, shapes like the
// corner marks, and too much of one colour.
function penalty(grid: boolean[][]): number {
  const size = grid.length;
  let score = 0;
  let dark = 0;
  const lines = [...grid, ...grid.map((_, column) => grid.map((row) => row[column]))];
  for (const line of lines) {
    let run = 1;
    for (let at = 1; at <= size; at += 1) {
      if (at < size && line[at] === line[at - 1]) run += 1;
      else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    const text = line.map((on) => (on ? "1" : "0")).join("");
    for (let at = 0; at + 11 <= size; at += 1) {
      const part = text.slice(at, at + 11);
      if (part === "10111010000" || part === "00001011101") score += 40;
    }
  }
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      if (grid[row][column]) dark += 1;
      if (row && column && grid[row][column] === grid[row - 1][column] && grid[row][column] === grid[row][column - 1] && grid[row][column] === grid[row - 1][column - 1]) score += 3;
    }
  }
  return score + 10 * Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5);
}

// The code as rows of squares (true: dark), without the light border it needs.
// Null: the text is too long for it.
export function qrSquares(value: string): boolean[][] | null {
  const text = new TextEncoder().encode(value);
  const version = VERSIONS.findIndex(([data, , blocks]) => text.length + 2 <= data * blocks) + 1;
  if (version === 0) return null;
  const size = 17 + 4 * version;
  const grid = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (row: number, column: number, dark: boolean) => {
    if (row < 0 || column < 0 || row >= size || column >= size) return;
    grid[row][column] = dark;
    fixed[row][column] = true;
  };

  for (let at = 0; at < size; at += 1) {
    set(6, at, at % 2 === 0);
    set(at, 6, at % 2 === 0);
  }
  for (const [row, column] of [[3, 3], [3, size - 4], [size - 4, 3]]) {
    for (let y = -4; y <= 4; y += 1) for (let x = -4; x <= 4; x += 1) {
      const ring = Math.max(Math.abs(x), Math.abs(y));
      set(row + y, column + x, ring !== 2 && ring !== 4);
    }
  }
  if (version > 1) {
    for (let y = -2; y <= 2; y += 1) for (let x = -2; x <= 2; x += 1) set(size - 7 + y, size - 7 + x, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }

  // Which mask was used, twice, with its own check bits (level M is 00).
  const drawFormat = (mask: number) => {
    let rest = mask << 10;
    for (let bit = 14; bit >= 10; bit -= 1) if ((rest >> bit) & 1) rest ^= 0x537 << (bit - 10);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    for (let at = 0; at < 15; at += 1) {
      const dark = ((bits >> at) & 1) === 1;
      set(at < 6 ? at : at < 8 ? at + 1 : size - 15 + at, 8, dark);
      set(8, at < 8 ? size - 1 - at : at === 8 ? 7 : 14 - at, dark);
    }
    set(size - 8, 8, true);
  };
  drawFormat(0);

  const bytes = codewords(text, version);
  let bit = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step += 1) {
      const row = up ? size - 1 - step : step;
      for (const column of [right, right - 1]) {
        if (fixed[row][column]) continue;
        grid[row][column] = bit < bytes.length * 8 && ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1) === 1;
        bit += 1;
      }
    }
  }

  const flip = (mask: number) => {
    for (let row = 0; row < size; row += 1) for (let column = 0; column < size; column += 1) {
      if (!fixed[row][column] && MASKS[mask](row, column)) grid[row][column] = !grid[row][column];
    }
  };
  let best = 0;
  let lowest = Infinity;
  for (let mask = 0; mask < MASKS.length; mask += 1) {
    flip(mask);
    drawFormat(mask);
    const score = penalty(grid);
    if (score < lowest) {
      lowest = score;
      best = mask;
    }
    flip(mask);
  }
  flip(best);
  drawFormat(best);
  return grid;
}
