import { useNudgeTold } from "@/hooks/use-nudge-told";
import { useNudges } from "@/hooks/use-nudges";
import { isBoardOffline, NUDGE_NOTES, nudgeLook, nudgeTold, sentNudge } from "@/lib/nudges";

/** What the line under a friend's board says about my nudge, and whether that board is offline. */
export function useNudgeLine() {
  const { canNudge, nudges } = useNudges();
  const told = useNudgeTold();
  return (boardId: string | null | undefined) => {
    const sent = sentNudge(nudges, boardId);
    const isOffline = isBoardOffline(nudges, boardId);
    const look = sent ? nudgeLook(sent, canNudge) : null;
    // Whether it still blinks on a board that is offline, nobody knows.
    const isKnown = !isOffline || look === "waiting" || look === "seen";
    return { isOffline, note: look && isKnown ? NUDGE_NOTES[look] : null, says: boardId && told === boardId ? nudgeTold(sent) : null };
  };
}
