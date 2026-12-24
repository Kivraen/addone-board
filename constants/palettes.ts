import { BoardPalette } from "@/types/addone";

export const boardPalettes: BoardPalette[] = [
  {
    id: "classic",
    name: "Classic",
    dayOn: "#FFFFFF",
    weekSuccess: "#4DFF00",
    weekFail: "#FF2D00",
    socket: "#090909",
    socketEdge: "#121212",
    rewardPrimary: "#C7904A",
    rewardSecondary: "#F5F1E8",
  },
  {
    id: "amber",
    name: "Sky",
    dayOn: "#3FBCFF",
    weekSuccess: "#FFFFFF",
    weekFail: "#000000",
    socket: "#090C0F",
    socketEdge: "#14191E",
    rewardPrimary: "#3FBCFF",
    rewardSecondary: "#EAF7FF",
  },
  {
    id: "ice",
    name: "Ice",
    dayOn: "#EAF9FF",
    weekSuccess: "#38D6FF",
    weekFail: "#8201D1",
    socket: "#090C0F",
    socketEdge: "#14191E",
    rewardPrimary: "#A7D9E8",
    rewardSecondary: "#E8F7FD",
  },
  {
    id: "rose",
    name: "Geek",
    dayOn: "#7DFF00",
    weekSuccess: "#7DFF00",
    weekFail: "#FF0000",
    socket: "#080C08",
    socketEdge: "#111711",
    rewardPrimary: "#6AF05A",
    rewardSecondary: "#D8FFC8",
  },
];

/** Without the names every object has: a stored "constructor" from someone's changed board is not a palette. */
export const paletteById: Record<string, BoardPalette> = Object.assign(
  Object.create(null),
  Object.fromEntries(boardPalettes.map((palette) => [palette.id, palette])),
);
