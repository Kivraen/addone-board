// What I can do with someone I follow, at the end of their page.

import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import type { SharedBoard } from "@/types/addone";

import { followPlace, useFollow } from "./follow-button";
import type { FollowableBoard } from "./follow-sheet";
import { useShareBoard } from "./share-board";

function ShareRow({ board, isOneOfMany }: { board: SharedBoard; isOneOfMany: boolean }) {
  const picture = useShareBoard(board);
  return (
    <>
      <SettingsRow busy={picture.busy} onPress={picture.busy ? undefined : picture.share} plain said={`share ${board.id}`} title={isOneOfMany ? `Share ${board.habitName} as a picture` : "Share as a picture"} />
      {picture.element}
    </>
  );
}

export function FollowedActions({ board, front, handle, hasMore, known, name, userId }: {
  /** The one in front, once its lights are here. */
  board: SharedBoard | null;
  front: string | null;
  handle: string | null;
  /** They have more boards than this one. */
  hasMore: boolean;
  known: () => FollowableBoard[];
  name: string;
  userId: string;
}) {
  const follow = useFollow({ handle, isFollowing: true, isRows: true, name, showsFlashes: true, userId });
  return (
    <SettingsGroup>
      {board ? <ShareRow board={board} isOneOfMany={hasMore} key={board.id} /> : null}
      {hasMore || follow.onlyThese ? <SettingsRow busy={follow.isReading} onPress={follow.busy ? undefined : () => void follow.choose(front, { isMenu: true, known })} said={followPlace(userId, "choose")} title="Choose boards" /> : null}
      <SettingsRow onPress={follow.busy ? undefined : () => void follow.end()} plain said={followPlace(userId, "end")} title="Unfollow" />
    </SettingsGroup>
  );
}
