export type HomeArrowKeysProps = { index: number; onGo: (index: number) => void; pageCount: number };

/** In a browser only: the left and right arrow keys go from board to board. */
export function HomeArrowKeys(_: HomeArrowKeysProps) {
  return null;
}
