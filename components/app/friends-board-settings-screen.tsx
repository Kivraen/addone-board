// One followed board: whether and how it shows on mine. People whose page
// can't be opened (friends from a share code) have only this.

import { BoardPhoto } from "@/components/board/board-photo";
import { BoardRevealSettings } from "@/components/community/board-reveal-settings";
import { CommunityScreen, LoadingCard, StateCard } from "@/components/community/community-ui";
import { useFollowedBoard } from "@/hooks/use-friends";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { followFlashCopy } from "@/lib/community/rules";

export function FriendsBoardSettingsScreen() {
  const { board, isLoading, refresh } = useFollowedBoard();
  const flash = board ? followFlashCopy(board.ownerName) : null;
  return (
    <CommunityScreen
      board={board ? <BoardPhoto cells={buildBoardCells(board)} dimmed={!board.celebrationEnabled} palette={getMergedPalette(board.paletteId, board.customPalette)} /> : undefined}
      fallbackHref="/friends"
      title={board?.ownerName ?? ""}
    >
      {board && flash ? (
        <BoardRevealSettings board={board} body={flash.body} title={flash.title} />
      ) : isLoading ? (
        <LoadingCard label="Loading…" />
      ) : (
        <StateCard actionLabel="Refresh" body="It may have been removed." icon="grid" onAction={refresh} title="This board isn’t here any more" />
      )}
    </CommunityScreen>
  );
}
