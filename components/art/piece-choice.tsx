import type { Choice } from "@/components/art/chooser-screen";
import { PieceBoard } from "@/components/art/art-board";
import { pieceFrame, stillOf, storyOf } from "@/lib/board-art/after-checkin";
import type { ArtPicture } from "@/lib/board-art/collection";
import type { AddOneDevice } from "@/types/addone";

/** A piece or a drawing to choose, with a line on how it changes. */
export function pieceChoice(piece: ArtPicture, device: AddOneDevice, { moving, reduced }: { moving: boolean; reduced: boolean }): Choice {
  // With Reduce Motion the preview stands still.
  const fast = reduced ? "" : ", fast in this preview";
  return {
    id: piece.id,
    name: piece.name,
    note: () => {
      const story = storyOf(piece.data);
      if (!story) return "Shows after your check-in";
      return story === "clock" ? `Follows the time of day${fast}` : `Changes until ${device.nextResetLabel.replace(/^Resets at /, "")}${fast}`;
    },
    preview: (elapsed) => pieceFrame(piece.data, elapsed),
    still: stillOf(piece.data),
    tile: <PieceBoard moving={moving} piece={piece} />,
  };
}
