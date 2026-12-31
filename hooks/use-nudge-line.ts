import { useTold } from "@/hooks/use-nudge-told";
import { useNudges } from "@/hooks/use-nudges";
import { isBoardOffline, NUDGE_NOTES, nudgeLook, nudgeTold, sentNudge } from "@/lib/nudges";

/** What the line under a friend's board says about my nudge or my cheer, and whether that board is offline. */
export function useNudgeLine() {
  const { canNudge, nudges } = useNudges();
  const told = useTold();
  return (boardId: string | null | undefined, userId?: string | null) => {
    const sent = sentNudge(nudges, boardId);
    const isOffline = isBoardOffline(nudges, boardId);
    const look = sent ? nudgeLook(sent, canNudge) : null;
    // Whether it still blinks on a board that is offline, nobody knows.
    const isKnown = !isOffline || look === "waiting" || look === "seen";
    const isTold = told !== null && told.of === (boardId ?? userId);
    return {
      cheerSays: isTold ? told.cheer : null,
      isOffline,
      note: look && isKnown ? NUDGE_NOTES[look] : null,
      says: isTold && !told.cheer ? nudgeTold(sent) : null,
    };
  };
}
