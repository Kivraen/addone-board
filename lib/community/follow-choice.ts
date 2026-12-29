// Following a whole person or only some of their boards: what the sheet's
// switches mean and what its button says. Pure, so the tests can load it alone.

export interface FollowChoice {
  /** The whole person, also boards they add later. */
  all: boolean;
  picked: string[];
}

interface Choices {
  /** All of theirs that I see. */
  boards: { habit: string; id: string }[];
  /** Those of them I follow now. */
  followed: string[];
  /** Following now, also when none of the boards followed can be seen. */
  isFollowing: boolean;
  /** They were picked: later boards stay out. */
  onlyThese: boolean;
}

const idsOf = ({ boards }: Pick<Choices, "boards">) => boards.map((board) => board.id);

/** As it is now, and everything for someone not followed yet. `adds`: "Follow" was pressed on this one of theirs. */
export function firstChoice(now: Choices, adds: string | null = null): FollowChoice {
  const all = !now.isFollowing || !now.onlyThese;
  return { all, picked: all ? idsOf(now) : idsOf(now).filter((id) => id === adds || now.followed.includes(id)) };
}

/** "All boards" off leaves the one that was in front: following only that one is one tap. */
export function switchAll(choice: FollowChoice, boards: Choices["boards"], front: string | null): FollowChoice {
  if (!choice.all) return { all: true, picked: idsOf({ boards }) };
  const ids = idsOf({ boards });
  return { all: false, picked: front !== null && ids.includes(front) ? [front] : ids.slice(0, 1) };
}

export function switchBoard(choice: FollowChoice, id: string, boards: Choices["boards"]): FollowChoice {
  const isOn = choice.picked.includes(id);
  return { all: false, picked: idsOf({ boards }).filter((theirs) => (theirs === id ? !isOn : choice.picked.includes(theirs))) };
}

/** The button of the sheet. `step`: what pressing it does. */
export function followStep(choice: FollowChoice, now: Choices): { label: string; step: "save" | "close" | null } {
  if (choice.picked.length === 0 && !choice.all) return { label: now.isFollowing ? "Save" : "Follow", step: null };
  if (now.isFollowing) {
    const before = firstChoice(now);
    // Following everything, a board can still be missing: its owner removed all followers of it.
    const isSame = before.all === choice.all && before.picked.join() === choice.picked.join() && choice.picked.every((id) => now.followed.includes(id));
    return isSame ? { label: "Done", step: "close" } : { label: "Save", step: "save" };
  }
  if (choice.all) return { label: "Follow all", step: "save" };
  if (choice.picked.length > 1) return { label: `Follow ${choice.picked.length} boards`, step: "save" };
  return { label: `Follow ${now.boards.find(({ id }) => id === choice.picked[0])!.habit}`, step: "save" };
}

/** The follow button is about the board in front, on a card and on a page. Without one it is about the person. */
export function followsFront(front: string | null, { followed, isFollowing }: Pick<Choices, "followed" | "isFollowing">): boolean {
  return front === null ? isFollowing : followed.includes(front);
}
