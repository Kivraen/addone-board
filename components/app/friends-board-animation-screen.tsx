// Which animation brings a followed board onto mine. A tap saves it and plays
// it on my board.

import { BoardPhoto } from "@/components/board/board-photo";
import { CommunityScreen, StateCard } from "@/components/community/community-ui";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { revealPlace, useBoardReveal } from "@/hooks/use-board-reveal";
import { useFollowedBoard } from "@/hooks/use-friends";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { playsNewAnimations, transitionOptionsFor } from "@/lib/celebration-transitions";

export function FriendsBoardAnimationScreen() {
  const { board, isLoading, refresh } = useFollowedBoard();
  const { chooseAnimation, hasOwnBoard, isSaving, myBoard, playing } = useBoardReveal();
  const locked = playing !== null || isSaving;
  const options = transitionOptionsFor(myBoard, board?.celebrationTransition);
  const waitsForUpdate = hasOwnBoard && !playsNewAnimations(myBoard);
  return (
    <CommunityScreen
      board={board ? <BoardPhoto cells={buildBoardCells(board)} palette={getMergedPalette(board.paletteId, board.customPalette)} /> : undefined}
      boardOnPhone={false}
      fallbackHref="/friends"
      loading={!board && isLoading && "Loading…"}
      title="Animation"
    >
      {board ? (
        <SettingsGroup footer={waitsForUpdate ? "Choosing one plays it on your board. 12 new ones come with your board’s next update." : hasOwnBoard ? "Choosing one plays it on your board." : undefined}>
          {options.map((option) => (
            <SettingsRow
              busy={playing === option.id}
              key={option.id}
              onPress={locked ? undefined : () => void chooseAnimation(board, option.id)}
              plain
              said={revealPlace(board, "transition", option.id)}
              title={option.label}
              trailing={
                board.celebrationTransition === option.id && playing !== option.id ? <Icon color={theme.colors.textPrimary} name="check" size={16} weight="semibold" /> : null
              }
            />
          ))}
        </SettingsGroup>
      ) : (
        <StateCard actionLabel="Refresh" body="It may have been removed." icon="grid" onAction={refresh} title="This board isn’t here any more" />
      )}
    </CommunityScreen>
  );
}
