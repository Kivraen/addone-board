// Community rules the screens follow: what a card may show, which button a
// person page offers, how a request moves, and the words for every limit and
// failure. Pure: no React, no Supabase. Tested in tests/community-rules.test.mjs.
//
// The database is the authority for every rule here; these only decide what
// the app shows before and after it asks.

import type {
  BoardChoice,
  BoardVisibility,
  CommunityMemberStatus,
  CommunityProblem,
  FollowerEntry,
  FollowingEntry,
  FollowStatus,
  ProfileStatus,
  ReportReason,
} from "./types";

export const HANDLE_MIN = 3;
export const HANDLE_MAX = 20;
export const DISPLAY_NAME_MAX = 40;
export const REPORT_NOTE_MAX = 1000;
export const MAX_FOLLOWING_BOARDS = 100;
export const MAX_PENDING_REQUESTS = 100;
export const HANDLE_CHANGE_DAYS = 30;

/**
 * Flash limits, the one place for every number the flash copy uses. Per board
 * that plays flashes: at most perBoardPerDay in total
 * (community_settings.flash_max_per_recipient_per_day) and perPersonPerDay
 * from any one person. Changing a flash switch is limited per hour
 * (flash_setting_changes_per_hour). Nothing plays in the quiet hours, in the
 * time zone of the board that would play it (flash_quiet_start, flash_quiet_end).
 */
export const FLASH_LIMITS = {
  perPersonPerDay: 5,
  perBoardPerDay: 20,
  settingChangesPerHour: 60,
  quietFrom: "10 PM",
  quietTo: "7 AM",
} as const;

/** What the per-follow switch on a person page does, in plain words. */
export function followFlashCopy(name: string) {
  return {
    title: "Flash my board when they complete",
    body: `${name}'s board shows on yours for a moment when they complete a day. At most ${FLASH_LIMITS.perPersonPerDay} times a day, and not between ${FLASH_LIMITS.quietFrom} and ${FLASH_LIMITS.quietTo}.`,
  };
}

/** Said once after a follow, to someone with a board: a new follow starts with its flash on. */
export const FOLLOWED_FLASH_NOTICE = "Their check-ins show on your board. Change it on their page.";

/**
 * The per-board switch on a board's visibility screen. It is the receiving
 * side (devices.flash_for_following): whether this board plays the flashes of
 * people you follow.
 */
export const BOARD_FLASH_COPY = {
  title: "Play flashes on this board from people I follow",
  body: "When someone you follow completes a day, their board shows on this one for a moment. Off keeps this board still.",
};

// ---------------------------------------------------------------------------
// Handle and name
// ---------------------------------------------------------------------------

/** What a person types, as the database will read it: no "@", no spaces, lower case. */
export function normalizeHandleInput(value: string) {
  return value.trim().replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
}

export function validateHandle(value: string): string | null {
  const handle = normalizeHandleInput(value);
  if (!handle) {
    return "Choose a username.";
  }
  if (!/^[a-z0-9_]+$/.test(handle)) {
    return "Use letters, numbers and _ only.";
  }
  if (handle.length < HANDLE_MIN) {
    return `At least ${HANDLE_MIN} characters.`;
  }
  if (handle.length > HANDLE_MAX) {
    return `At most ${HANDLE_MAX} characters.`;
  }
  return null;
}

export function cleanDisplayName(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export function validateDisplayName(value: string): string | null {
  const name = cleanDisplayName(value);
  if (!name) {
    return "Add a name people will see.";
  }
  if (name.length > DISPLAY_NAME_MAX) {
    return `At most ${DISPLAY_NAME_MAX} characters.`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    return "Use plain letters.";
  }
  return null;
}

// The two name fields: "First Last", null when both are empty (the board stays
// hidden), or what is wrong and where.
export type NameCheck = { field: "first" | "last"; ok: false; problem: "missingFirst" | "missingLast" | "tooLong" } | { first: string; last: string; ok: true; shown: string | null };

export function checkNames(rawFirst: string, rawLast: string): NameCheck {
  const [first, last] = [cleanDisplayName(rawFirst), cleanDisplayName(rawLast)];
  if (!first && !last) return { first, last, ok: true, shown: null };
  if (!first) return { field: "first", ok: false, problem: "missingFirst" };
  if (!last) return { field: "last", ok: false, problem: "missingLast" };
  const shown = `${first} ${last}`;
  if ([...shown].length > DISPLAY_NAME_MAX) return { field: "last", ok: false, problem: "tooLong" };
  return { first, last, ok: true, shown };
}

export const NAME_PROBLEMS = {
  missingFirst: "Add your first name too, or leave both empty.",
  missingLast: "Add your last name too, or leave both empty.",
  tooLong: "Use at most 40 characters for both names together.",
} as const;

/** The day a changed handle can change again, or null when it can change now. */
export function handleChangeAvailableOn(handleChangedAt: string | null, now: Date = new Date()): Date | null {
  if (!handleChangedAt) {
    return null;
  }
  const changed = new Date(handleChangedAt);
  if (!Number.isFinite(changed.getTime())) {
    return null;
  }
  const next = new Date(changed.getTime() + HANDLE_CHANGE_DAYS * 86_400_000);
  return next.getTime() > now.getTime() ? next : null;
}

export function profileStatusMessage(status: ProfileStatus): string | null {
  switch (status) {
    case "ok":
      return null;
    case "rate_limited":
      return "Too many tries for now. Try again in an hour.";
    case "unavailable":
      return "Your community access is paused.";
    case "not_joined":
      return "Show a board to everyone first.";
    case "handle_invalid":
      return "Use 3 to 20 letters, numbers or _.";
    case "handle_unavailable":
      return "That username is not available.";
    case "handle_change_too_soon":
      return `You can change your handle once every ${HANDLE_CHANGE_DAYS} days.`;
    case "display_name_invalid":
      return `Use 1 to ${DISPLAY_NAME_MAX} characters in one alphabet, with no hidden characters.`;
    case "display_name_unavailable":
      return "That name is not available.";
    case "age_required":
      return "Confirm you're 18 or older to join.";
    case "unknown":
      return "We couldn't save this. Try again.";
  }
}

/** Which field a profile status belongs to, so the form can mark it. */
export function profileStatusField(status: ProfileStatus): "handle" | "displayName" | "form" | null {
  switch (status) {
    case "ok":
      return null;
    case "handle_invalid":
    case "handle_unavailable":
    case "handle_change_too_soon":
      return "handle";
    case "display_name_invalid":
    case "display_name_unavailable":
      return "displayName";
    default:
      return "form";
  }
}

interface NamesAndUsername {
  firstName: string;
  lastName: string;
  username: string;
}

/**
 * What saving the Profile page changes for the people who see my boards. Others
 * see first and last name. The database ignores direct writes to the shown name
 * and the username of someone in People, so these go through the community's own
 * call. null: nothing they typed changed (a new photo alone never renames).
 */
export function communityChangeFromProfile(input: { draft: NamesAndUsername; joined: boolean; saved: NamesAndUsername }): { displayName: string; handle: string | null } | null {
  if (!input.joined) return null;
  const clean = (names: NamesAndUsername) => ({ name: cleanDisplayName(`${names.firstName} ${names.lastName}`), username: normalizeHandleInput(names.username) });
  const draft = clean(input.draft);
  const saved = clean(input.saved);
  const renamed = draft.username !== saved.username;
  if (!renamed && draft.name === saved.name) return null;
  return { displayName: draft.name, handle: renamed ? draft.username : null };
}

/** Under the names: what others see, said before saving when it is about to change. */
export function shownNameNote(input: { change: { displayName: string } | null; shownName: string | null }) {
  const { change, shownName } = input;
  if (change?.displayName && shownName && change.displayName !== shownName) {
    return `Others see ${shownName} now. After saving they see ${change.displayName}.`;
  }
  return "Others see your first and last name.";
}

// ---------------------------------------------------------------------------
// Shown to everyone, or hidden
// ---------------------------------------------------------------------------

/** A board is shown to everyone or hidden. "By request" is from before and counts as hidden. */
export function isShown(visibility: BoardVisibility | null | undefined) {
  return visibility === "public";
}

/** The board settings row: the current choice, or why it isn't known. */
export function visibilityRowDetail(input: { isLoading: boolean; failed: boolean; visibility: BoardVisibility | null }) {
  if (input.isLoading) return "Loading…";
  if (input.failed || !input.visibility) return "Couldn't load";
  return isShown(input.visibility) ? "Everyone" : "Hidden";
}

export const SHOW_BOARD_COPY = {
  title: "Show this board to everyone",
  shown: "Anyone on AddOne can see your name, habit and progress on this board, and follow you.",
  hidden: "Only people you follow, and people who already follow you, can see it.",
};

/** The same for a habit without a board. Everyone lists boards only, so it is found by name. */
export const SHOW_HABIT_COPY = {
  title: "Show this habit",
  shown: "People who look you up can see your name, habit and progress, and follow you.",
  hidden: SHOW_BOARD_COPY.hidden,
};

export function whoSeesTitle(device: { inApp?: boolean }) {
  return device.inApp ? "Who sees this habit" : "Who sees this board";
}

/** What blocking someone does. */
export const BLOCK_COPY = "You stop seeing and following each other. They aren’t told.";

/** Asked once, of everyone who has a board and hasn't said yet who sees it. */
export function shouldAskToShow(choice: BoardChoice | null) {
  return choice !== null && !choice.answered && choice.boards > 0;
}

/** What stands before other people's boards. With the community off there is nothing to ask. */
export function peopleGateState(input: { available: boolean; choice: BoardChoice | null; choiceFailed: boolean; isLoadingMe: boolean }): "loading" | "ask" | "failed" | "open" {
  if (input.isLoadingMe) return "loading";
  if (!input.available) return "open";
  if (!input.choice) return input.choiceFailed ? "failed" : "loading";
  return shouldAskToShow(input.choice) ? "ask" : "open";
}

/**
 * Who will see a board that is being set up. Asked once, at the end of setup, and the answer
 * holds for boards added later. "unknown": setup says nothing, the board is hidden, and People asks.
 */
export function newBoardVisibility(choice: BoardChoice | null): "shown" | "hidden" | "ask" | "unknown" {
  if (!choice) return "unknown";
  return !choice.answered ? "ask" : choice.shown ? "shown" : "hidden";
}

/** The question who sees the board, asked once. The browser setup page asks it in the same words. */
export const SHARING = {
  intro: "Follow each other and see who did it today.",
  keep: "Keep private",
  missingName: "Add your first and last name.",
  noName: "Your name",
} as const;

type SharedThing = "board" | "boards" | "habit";

/** What each answer means. A habit without a board isn't listed under Everyone, and is private as it is. */
export function sharingMeans(thing: SharedThing, { hasDays }: { hasDays: boolean }) {
  const what = hasDays ? "this with all its days, and your photo" : "this and your photo";
  return thing === "habit"
    ? { shared: `Shared: people who look you up see ${what}.`, private: "Now only people you follow and friends you already share with see it." }
    : thing === "boards"
      ? { shared: "Shared: everyone on AddOne sees all your boards with their days, your name and your photo.", private: "Private: only people you follow and friends you already share with see them." }
      : { shared: `Shared: everyone on AddOne sees ${what}.`, private: "Private: only people you follow and friends you already share with see it." };
}

/** After a "Share" without an answer: it may have arrived. */
export function maybeSharedCopy(problem: string, thing: SharedThing) {
  return `${problem}. Your ${thing} may be shared already. Try again${thing === "habit" ? "" : ", or keep it private"}.`;
}

/** "Keep private" is for everything they have. Said to someone who shows a habit in the app. */
export function keepHidesHabitCopy(habit: string) {
  return `Keep private also hides ${habit}, your habit in the app, which you share now.`;
}

/**
 * A first idea for the @username, from the name: "Zoë de Vries" is zoedevries. Empty when the
 * name has no letters a username can hold. `taken`: the number to add when the plain one is.
 */
export function suggestUsername(first: string, last: string, taken: number | null = null): string {
  const plain = `${first}${last}`
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const number = taken === null ? "" : String(taken);
  const name = plain.slice(0, HANDLE_MAX - number.length);
  return !name || name.length + number.length < HANDLE_MIN ? "" : `${name}${number}`;
}

export function usernameKeptCopy(username: string) {
  return `Your username is @${username} already. Share with it?`;
}

export function usernameTakenCopy(username: string, next: string) {
  return `@${username} is not available. ${next ? `Is @${next} OK?` : "Try another one."}`;
}

/** Said before setup ends, only when this very board is known to be private. */
export const NEW_BOARD_PRIVATE_COPY = "This board is private. You can change this any time in Profile.";

/** Said before setup ends to someone who has chosen to show their boards. */
export function newBoardShownCopy(name: string | null | undefined) {
  const shown = name?.trim();
  return `Everyone can see this board${shown ? `, under the name ${shown}` : ""}. Hide it in Profile.`;
}

/**
 * Said before every follow by someone with a hidden board: the followed person
 * will see it. Also while it isn't known whether one is hidden. Null when there
 * is nothing to say.
 */
export function followShowsBoardCopy(input: {
  /** A habit in the app, or the list of boards isn't there yet. It doesn't count as a board, and is seen all the same. */
  appHabit: boolean;
  choice: BoardChoice | null;
  /** "habit": of all of them, only the habit in the app is hidden. */
  hiddenBoard: "yes" | "habit" | "no" | "unknown";
  name: string;
}) {
  if (input.hiddenBoard === "no") return null;
  if (input.hiddenBoard === "habit" || (input.choice ? input.choice.boards === 0 : input.appHabit)) {
    return input.appHabit ? { title: `${input.name} will see your habit`, body: "The people you follow can see your habit and its days." } : null;
  }
  if (input.choice && input.choice.boards > 1) {
    return {
      title: `${input.name} will see your boards`,
      body:
        input.hiddenBoard === "yes"
          ? "You hide a board, but the people you follow can see it."
          : "The people you follow can see your boards, also when they are hidden from everyone else.",
    };
  }
  return {
    title: `${input.name} will see your board`,
    body:
      input.hiddenBoard === "yes"
        ? "Your board is hidden, but the people you follow can see it."
        : "The people you follow can see your board, also when it is hidden from everyone else.",
  };
}

/** Said on a board that has been quiet for days, so an old picture doesn't look like today's. */
export function quietBoardText(lastActivityAt: string | null, now = Date.now()): string | null {
  const days = lastActivityAt ? Math.floor((now - Date.parse(lastActivityAt)) / 86_400_000) : 0;
  if (!(days >= 2)) return null;
  return days < 14 ? `Last active ${days} days ago` : `Last active ${Math.floor(days / 7)} weeks ago`;
}

/** The server searches from 2 to 40 characters (search_community_boards). */
export const BOARD_SEARCH_MAX = 40;

/** What to search for, or null while there is too little typed. */
export function searchText(typed: string): string | null {
  const text = typed.trim().replace(/\s+/g, " ");
  return Array.from(text).length >= 2 ? text : null;
}

// ---------------------------------------------------------------------------
// People: who I follow, who follows me
// ---------------------------------------------------------------------------

/** A person in a sentence: names repeat, so the @username goes with it. */
export function nameWithHandle(name: string, handle: string | null | undefined): string {
  return handle ? `${name} (@${handle})` : name;
}

/** One row a person, however many boards the follow covers, newest first. */
export function onePerPerson<T extends { userId: string }>(entries: T[]): T[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.userId)) return false;
    seen.add(entry.userId);
    return true;
  });
}

/** So long a new follower has a line on People, unless I follow them back first. */
const NEW_FOLLOWER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Who started following me lately and isn't followed back, newest first. Takes every row of the list, newest first:
 * a new board brings its own row for each follower, so nobody with an older row is new. A friend from a share code isn't either.
 */
export function newFollowers<T extends { since: string | null; source: "legacy" | "community"; userId: string }>(rows: T[], followingIds: ReadonlySet<string>, now = Date.now()): T[] {
  const isRecent = ({ since, source }: T) => source === "community" && since !== null && now - Date.parse(since) < NEW_FOLLOWER_MS;
  const known = new Set(rows.filter((row) => !isRecent(row)).map((row) => row.userId));
  return onePerPerson(rows).filter(({ userId }) => !known.has(userId) && !followingIds.has(userId));
}

// ---------------------------------------------------------------------------
// Following
// ---------------------------------------------------------------------------

export function followStatusMessage(
  status: FollowStatus,
  name: string,
  /** For the cap message: boards followed now, and public boards this follow would add. */
  counts?: { following: number; adding: number },
): { tone: "success" | "error"; text: string } {
  switch (status) {
    case "following":
      return { tone: "success", text: `You follow ${name}.` };
    case "requested":
      return { tone: "success", text: `Request sent. You see ${name}'s board after they approve.` };
    case "following_and_requested":
      return { tone: "success", text: `Following. Request sent for ${name}'s other boards.` };
    case "rate_limited":
      return { tone: "error", text: "Too many requests today. Try again tomorrow." };
    case "join_required":
      return { tone: "error", text: "Following is paused for you. Contact support if you think this is a mistake." };
    case "name_not_allowed":
      return { tone: "error", text: "Your name can’t be shown to others. Change it in Profile, then try again." };
    case "following_limit": {
      const room = counts ? Math.max(0, MAX_FOLLOWING_BOARDS - counts.following) : 0;
      if (counts && counts.adding > room) {
        return {
          tone: "error",
          text: `You follow ${counts.following} of the ${MAX_FOLLOWING_BOARDS} boards allowed, and this adds ${counts.adding}. ${room === 0 ? "Unfollow one to make room." : `There is room for ${room}. Unfollow ${counts.adding - room} to make room.`}`,
        };
      }
      return {
        tone: "error",
        text: `You can follow up to ${MAX_FOLLOWING_BOARDS} boards. Unfollow some to make room.`,
      };
    }
    case "request_limit":
      return {
        tone: "error",
        text: `You have ${MAX_PENDING_REQUESTS} requests waiting, the most allowed. Cancel one to send another.`,
      };
    case "unavailable":
      return { tone: "error", text: `${name} can't be followed right now.` };
  }
}

/** On a person's page: the reader sees this board, others may not. */
export const HIDDEN_BOARD_NOTE = "Not shown to everyone.";

/** The confirm for removing a follower. The people I follow see my boards, so removing one of them doesn't end that. */
export function removeFollowerCopy(isFollowing: boolean, boards = 1) {
  const mine = boards > 1 ? "boards" : "board";
  if (isFollowing) return `They stop following you. You follow them, so they still see your ${mine}. To stop that, unfollow them too.`;
  return `They stop following you. ${boards > 1 ? "Boards shown to everyone they can still see and follow again." : "If your board is shown to everyone, they can still see it and follow it again."}`;
}

/** "Follows only Gym", for someone who picked some of my boards. Null when they follow all of them, or it isn't known which. */
export function followsOnly(mine: { boardId: string | null; habit: string }[], followed: (string | null)[]): string | null {
  const names = mine.filter(({ boardId }) => boardId && followed.includes(boardId)).map(({ habit }) => habit);
  return names.length > 0 && names.length < mine.length ? `Follows only ${names.join(", ")}` : null;
}

/**
 * Unfollow (unfollow_person) ends every follow of that person, one made with
 * a share code too.
 */
export const UNFOLLOW_COPY = "Their boards leave your list, and your board stops flashing when they complete.";

/** Whether a card or row is the signed-in person's own, by user id. */
export function isOwn(ownerUserId: string | null | undefined, me: { userId: string | null } | null | undefined) {
  return Boolean(ownerUserId && me?.userId && ownerUserId === me.userId);
}

/** Everyone and its search are about other people: the signed-in person's own boards are on Home. */
export function otherPeoplesBoards<T extends { ownerUserId: string }>(boards: T[], userId: string | null): T[] {
  return boards.filter((board) => !isOwn(board.ownerUserId, { userId }));
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export const REPORT_REASONS: { value: ReportReason; label: string }[] = [
  { value: "spam", label: "Spam" },
  { value: "harassment", label: "Harassment or bullying" },
  { value: "hate", label: "Hate" },
  { value: "sexual_content", label: "Sexual content" },
  { value: "violence", label: "Violence or threats" },
  { value: "self_harm", label: "Self-harm" },
  { value: "impersonation", label: "Pretending to be someone" },
  { value: "underage", label: "Under 18" },
  { value: "other", label: "Something else" },
];

export function reportFormState(input: { reason: ReportReason | null; note: string }) {
  const noteTooLong = input.note.trim().length > REPORT_NOTE_MAX;
  return { canSubmit: Boolean(input.reason) && !noteTooLong, noteTooLong };
}

// ---------------------------------------------------------------------------
// Member status and failures
// ---------------------------------------------------------------------------

/** A line the Friends tab shows when the person's own community status is not active. */
export function memberNotice(status: CommunityMemberStatus): { title: string; body: string } | null {
  switch (status) {
    case "active":
      return null;
    case "hidden":
      return {
        title: "You're hidden for now",
        body: "Others don't find you in the app for now. This lasts up to 7 days while a person reviews reports about you, then lifts unless they confirm it. People who follow you still see your boards. Contact support if you think this is a mistake.",
      };
    case "suspended":
      return {
        title: "Community paused",
        body: "Your community access is paused. Your own boards keep working. Contact support if you think this is a mistake.",
      };
  }
}

function errorText(error: unknown) {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (typeof error === "object") {
    const record = error as { message?: unknown; code?: unknown; details?: unknown };
    return [record.code, record.message, record.details].filter((part) => typeof part === "string").join(" ");
  }
  return String(error);
}

/**
 * Turns any failed community call into one of the screens the app has for it.
 * Knows the server's own messages (C1 SQL): 'rate_limited' with 54000 comes
 * from the hourly limits (search, Everyone, flash switches); "Too many
 * requests today" from the daily ones.
 */
export function classifyCommunityError(error: unknown): CommunityProblem {
  const text = errorText(error);
  if (/too many requests today/i.test(text)) {
    return {
      kind: "rate_limited",
      title: "Too many requests today. Try again tomorrow.",
      body: "You've done this a lot today.",
      canRetry: false,
    };
  }
  if (/rate_limited|54000|too many/i.test(text)) {
    return {
      kind: "rate_limited",
      title: "Too many requests. Try again in an hour.",
      body: "You've done this a lot in the last hour.",
      canRetry: false,
    };
  }
  if (/no answer in time/i.test(text)) {
    return {
      kind: "offline",
      title: "Couldn’t reach AddOne",
      body: "Check your connection and try again.",
      canRetry: true,
    };
  }
  if (/network request failed|failed to fetch|fetch failed|networkerror|timed? ?out|offline|load failed/i.test(text)) {
    return {
      kind: "offline",
      title: "You're offline",
      body: "Connect to the internet and try again.",
      canRetry: true,
    };
  }
  if (/follow request not found|follow not found/i.test(text)) {
    return {
      kind: "request_gone",
      title: "This request is no longer open.",
      body: "It was answered, cancelled or removed.",
      canRetry: false,
    };
  }
  if (/authentication required|jwt expired|not authenticated/i.test(text)) {
    return {
      kind: "signed_out",
      title: "Sign in again",
      body: "Your session ended. Sign in and try again.",
      canRetry: false,
    };
  }
  if (/suspended/i.test(text)) {
    return {
      kind: "suspended",
      title: "Community paused",
      body: "Your community access is paused.",
      canRetry: false,
    };
  }
  if (/join_required/i.test(text)) {
    return {
      kind: "join_required",
      title: "Show your boards first",
      body: "Open People to choose.",
      canRetry: false,
    };
  }
  if (/board not found/i.test(text)) {
    return {
      kind: "error",
      title: "This board isn't on your account any more.",
      body: "Go back and open it again.",
      canRetry: false,
    };
  }
  if (/you cannot block this account/i.test(text)) {
    return {
      kind: "error",
      title: "You can't block this account.",
      body: "Contact support if they bother you.",
      canRetry: false,
    };
  }
  if (/not found/i.test(text)) {
    return {
      kind: "not_found",
      title: "Not found",
      body: "This person isn't here any more, or the link is old.",
      canRetry: false,
    };
  }
  return {
    kind: "error",
    title: "Something went wrong",
    body: "We couldn't load this. Try again.",
    canRetry: true,
  };
}

// ---------------------------------------------------------------------------
// Live cards to person pages
// ---------------------------------------------------------------------------

/**
 * The handle behind a live board card (the shared-board read), found in the
 * following list: by owner user id, else by board id. Only people with a
 * community handle have a page; a share-code friend who never joined has
 * none, so the card stays as it is. `ownerName` matches only when the caller
 * says so (demo data, whose cards carry no ids).
 */
export function handleForSharedBoard(
  board: { ownerUserId?: string | null; boardId?: string | null; ownerName?: string | null },
  following: Pick<FollowingEntry, "ownerUserId" | "boardId" | "handle" | "displayName" | "status">[],
  options?: { matchByName?: boolean },
): string | null {
  const followed = following.filter((entry) => entry.status === "following" && entry.handle);
  const byOwner = board.ownerUserId ? followed.find((entry) => entry.ownerUserId === board.ownerUserId) : undefined;
  if (byOwner) return byOwner.handle;
  const byBoard = board.boardId ? followed.find((entry) => entry.boardId === board.boardId) : undefined;
  if (byBoard) return byBoard.handle;
  if (options?.matchByName && board.ownerName) {
    const byName = followed.filter((entry) => entry.displayName === board.ownerName);
    if (byName.length === 1) return byName[0].handle;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Following: share-code boards (live) plus community boards (polled)
// ---------------------------------------------------------------------------

/** How often the Friends tab re-reads community boards while it is visible. The server allows 360 reads an hour. */
export const FOLLOWING_BOARDS_POLL_MS = 60_000;

/** The boards I follow, while the tab is open: a friend's press should show within seconds. */
export const FOLLOWED_BOARDS_POLL_MS = 20_000;

interface FollowedBoardLike {
  id: string;
  boardId?: string | null;
  source?: "legacy" | "community";
}

/**
 * One Following list. Share-code boards come first, in the order the shared
 * read gives them (they stay live); community boards follow, newest follow
 * first as list_following_boards sends them. A board that is in both (the
 * same board id) shows once, as the share-code board. Two boards of one
 * person are two cards.
 */
export function mergeFollowingBoards<T extends FollowedBoardLike>(legacy: T[], community: T[]): T[] {
  const seenBoards = new Set<string>();
  const seenIds = new Set<string>();
  const merged: T[] = [];
  for (const board of legacy) {
    if (seenIds.has(board.id)) continue;
    seenIds.add(board.id);
    if (board.boardId) seenBoards.add(board.boardId);
    merged.push(board);
  }
  for (const board of community) {
    const key = board.boardId ?? board.id;
    if (seenBoards.has(key) || seenIds.has(board.id)) continue;
    seenBoards.add(key);
    seenIds.add(board.id);
    merged.push(board);
  }
  return merged;
}

/**
 * After a failed community-boards read: past the hourly limit, keep the
 * last list and say nothing. Any other failure is an error, with the last
 * list kept on screen by the query.
 */
export function followingBoardsAfterError<T>(previous: T[] | undefined, error: unknown): { keep: T[] } | { fail: unknown } {
  if (classifyCommunityError(error).kind === "rate_limited" && previous !== undefined) {
    return { keep: previous };
  }
  return { fail: error };
}

/**
 * Which call changes a followed board's flash: set_follow_flash for a
 * community follow, the old membership update for a share-code board.
 */
export function flashPathFor(board: { source?: "legacy" | "community" }): "set_follow_flash" | "membership" {
  return board.source === "community" ? "set_follow_flash" : "membership";
}

/** A community board can't be removed on its own: you unfollow the person. */
export const COMMUNITY_BOARD_REMOVE_MESSAGE = "This board is from the community. To stop seeing it, unfollow them from their page.";

// ---------------------------------------------------------------------------
// Stable empties for hooks
// ---------------------------------------------------------------------------

// A hook that returns `query.data ?? []` hands out a new array on every
// render while there is no data, and any effect that depends on it runs
// forever ("Maximum update depth exceeded"). Hooks return these instead.
const EMPTY_LIST: unknown[] = [];
const EMPTY_RECORD: Record<string, unknown> = {};

/** The list, or one shared empty list (the same object every time). */
export function listOrEmpty<T>(value: T[] | null | undefined): T[] {
  return value ?? (EMPTY_LIST as T[]);
}

/** The record, or one shared empty record (the same object every time). */
export function recordOrEmpty<T>(value: Record<string, T> | null | undefined): Record<string, T> {
  return value ?? (EMPTY_RECORD as Record<string, T>);
}
