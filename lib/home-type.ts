// Measure the actual system font. Breaks are display-only and never written to the board.
export type MeasureHomeText = (lines: string[], size: number, spacing: number, title: boolean) => number[];

export function homeText(value: string, available: number, scale: number, title: boolean, measure?: MeasureHomeText) {
  const width = Math.max(1, available - 3);
  const large = title ? Math.min(56, Math.round(available * 0.148)) : available < 340 ? 17 : 18;
  const wrapped = title ? Math.round(large * 0.76) : large;
  const floor = title ? Math.max(25, Math.round(large * 0.53)) : 16;
  const spacing = (size: number) => (title ? -size * 0.036 : -0.18);
  const result = (size: number, text = value) => ({
    text,
    fontSize: size,
    letterSpacing: spacing(size),
    lineHeight: Math.ceil(size * (title ? 1.13 : 1.34)),
  });
  // Let accessibility text reflow freely instead of shrinking it back down.
  if (!value || !measure) return result(wrapped);
  if (scale > 1.2) {
    // Only so far that the longest word stays whole.
    const longest = Math.max(...measure(value.split(/\s+/), wrapped * scale, spacing(wrapped), title));
    return result(longest > width ? Math.max(Math.ceil(floor / scale), Math.floor((wrapped * width) / longest)) : wrapped);
  }

  const widths = (lines: string[], size: number) => measure(lines, size * scale, spacing(size), title);
  const [natural] = widths([value], large);
  if (natural <= width) return result(large);

  // Keep a near-fit title on one line. Preserve the body size for short goals.
  const single = Math.floor((large * width) / natural);
  if (title && single >= large * 0.82 && widths([value], single)[0] <= width) return result(single);

  const words = value.split(" ");
  const pairs = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")]);
  if (pairs.length) {
    const measured = widths(pairs.flat(), wrapped);
    let best = 0;
    let longest = Infinity;
    for (let i = 0; i < pairs.length; i++) {
      const span = Math.max(measured[i * 2], measured[i * 2 + 1]);
      if (span < longest) {
        best = i;
        longest = span;
      }
    }
    const lines = pairs[best];
    // Recheck at the new point size because SF's optical shape also changes with size.
    let size = Math.min(wrapped, Math.floor((wrapped * width) / longest));
    while (size >= floor) {
      if (widths(lines, size).every((w) => w <= width)) return result(size, lines.join("\n"));
      size--;
    }
  }
  // Balance single, oversized Latin words without splitting emoji or combining marks.
  if (/^[A-Za-z0-9]+$/.test(value)) {
    for (let count = 2; count <= 4; count++) {
      const lines = Array.from({ length: count }, (_, i) =>
        value.slice(Math.round((i * value.length) / count), Math.round(((i + 1) * value.length) / count)),
      );
      const span = Math.max(...widths(lines, wrapped));
      const size = Math.min(wrapped, Math.floor((wrapped * width) / span));
      if (size >= floor && widths(lines, size).every((w) => w <= width)) return result(size, lines.join("\n"));
    }
  }
  // Scripts without word boundaries use native line breaking.
  // Allow extra lines rather than clipping or reducing the text below the floor.
  return result(title ? Math.max(floor, Math.min(wrapped, single)) : floor);
}
