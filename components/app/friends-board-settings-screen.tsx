// One followed board: whether its owner is on Home, and whether and how it shows on mine. People whose page
// can't be opened (friends from a share code) have only this.

import { BoardPhoto } from "@/components/board/board-photo";
import { BoardRevealSettings } from "@/components/community/board-reveal-settings";
import { CommunityScreen, StateCard } from "@/components/community/community-ui";
import { OnHomeSwitch } from "@/components/community/on-home-switch";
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
      loading={!board && isLoading && "Loading…"}
      title={board?.ownerName ?? ""}
    >
      {board && flash ? (
        <>
          {board.ownerUserId ? <OnHomeSwitch userId={board.ownerUserId} /> : null}
          <BoardRevealSettings board={board} body={flash.body} title={flash.title} />
        </>
      ) : (
        <StateCard actionLabel="Refresh" body="It may have been removed." icon="grid" onAction={refresh} title="This board isn’t here any more" />
      )}
    </CommunityScreen>
  );
}
