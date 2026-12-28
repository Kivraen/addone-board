// Several boards on one account (stage C2): the order the boards are shown in, the pages of the
// home pager, and which page is on screen. Plain data in, plain data out; the home screen
// (components/app/home-screen.tsx) is the adapter.

/** The most boards one account owns from the app. The database allows more; the app stops here. */
export const MAX_OWNED_BOARDS = 5;

/** The key of the last home page, the one that starts setup for another board. */
export const ADD_BOARD_PAGE_KEY = "add-board";

/**
 * The board whose setup stopped after it joined the account and before its habit was saved. It is
 * not listed as a board yet, so Home and "Add a board" offer to finish it instead.
 */
export function findUnfinishedSetup(
  devices: readonly {
    accountRemovalState: string;
    id: string;
    pendingOnboardingFinalization?: boolean;
    pendingOnboardingSessionId?: string | null;
  }[],
): { deviceId: string; sessionId: string } | null {
  for (const device of devices) {
    if (device.pendingOnboardingFinalization && device.pendingOnboardingSessionId && device.accountRemovalState === "active") {
      return { deviceId: device.id, sessionId: device.pendingOnboardingSessionId };
    }
  }

  return null;
}

export type OwnedBoardOrderInput = {
  /** The habit and its days. They keep this id when they move to another board. */
  boardId?: string | null;
  id: string;
  /** When this account became the board's owner (owner membership approved, else created). */
  ownedSince?: string | null;
};

export type HomePage =
  | { kind: "board"; deviceId: string; key: string }
  /** `finishes`: a board is in the account already, and its setup comes first. */
  | { kind: "add"; key: typeof ADD_BOARD_PAGE_KEY; finishes?: true };

function ownedSinceMs(value: string | null | undefined) {
  if (!value) {
    return Number.POSITIVE_INFINITY;
  }

  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

/** What the person's own order remembers a board by: its habit, so a replaced board keeps its place. */
export function boardOrderKey(device: Pick<OwnedBoardOrderInput, "boardId" | "id">) {
  return device.boardId ?? device.id;
}

/**
 * The display order of the owned boards: first the ones the person put in order themselves
 * (`order`, by boardOrderKey), then the rest by claim date, oldest first. So a new board is
 * always added at the end and the pages never reshuffle. A board with no known date goes after
 * the dated ones; ties go by id so the order does not depend on the order the backend happened
 * to return.
 */
export function orderOwnedDevices<T extends OwnedBoardOrderInput>(devices: readonly T[], order: readonly string[] = []): T[] {
  const places = new Map(order.map((key, index) => [key, index]));
  const placeOf = (device: T) => places.get(boardOrderKey(device)) ?? order.length;
  return [...devices].sort((left, right) => {
    const placed = placeOf(left) - placeOf(right);
    if (placed !== 0) {
      return placed;
    }

    const leftMs = ownedSinceMs(left.ownedSince);
    const rightMs = ownedSinceMs(right.ownedSince);
    if (leftMs !== rightMs) {
      return leftMs < rightMs ? -1 : 1;
    }

    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

/**
 * What to call each board in a list, by device id. The habit's name says it, unless two boards
 * have the same one: then each also gets its place on Home, "Read (board 2)".
 * `devices` in home-page order.
 */
export function boardLabels(devices: readonly { id: string; name: string }[]): Record<string, string> {
  const sameName = (name: string) => name.trim().toLocaleLowerCase();
  const counts = new Map<string, number>();
  for (const { name } of devices) {
    counts.set(sameName(name), (counts.get(sameName(name)) ?? 0) + 1);
  }

  return Object.fromEntries(
    devices.map(({ id, name }, index) => [id, (counts.get(sameName(name)) ?? 0) > 1 ? `${name.trim()} (board ${index + 1})` : name]),
  );
}

/** The boards that count toward the cap. A habit kept in the app alone (`inApp`) is not a board. */
export function ownedBoardCount(devices: readonly { id: string; inApp?: boolean }[]) {
  return devices.filter((device) => !device.inApp).length;
}

/** Also the board whose setup isn't finished. While its setup is open it is among the listed ones already. */
export function boardCountWithUnfinished(devices: readonly { id: string; inApp?: boolean }[], unfinishedSetup: { deviceId: string } | null) {
  const isMissing = unfinishedSetup !== null && !devices.some((device) => device.id === unfinishedSetup.deviceId);
  return ownedBoardCount(devices) + (isMissing ? 1 : 0);
}

/** Whether the account may add another board. */
export function canAddOwnedBoard(boardCount: number, max = MAX_OWNED_BOARDS) {
  return boardCount < max;
}

/**
 * The home pages for the listed boards, in order, then the "Add a board" page while there are
 * two or more boards and the account is below the cap. No boards means no pages (the empty
 * state is not a pager). One board means one page: the screen looks and behaves as it did
 * before several boards existed; that person adds a board from Settings > General. A board whose setup isn't
 * finished has no page of its own: the last page says so, also next to a single board or habit.
 */
export function buildHomePages(deviceIds: readonly string[], hasUnfinishedSetup = false, max = MAX_OWNED_BOARDS): HomePage[] {
  if (deviceIds.length === 0) {
    return [];
  }

  const pages: HomePage[] = deviceIds.map((deviceId) => ({ deviceId, key: deviceId, kind: "board" as const }));
  if (hasUnfinishedSetup) {
    pages.push({ finishes: true, key: ADD_BOARD_PAGE_KEY, kind: "add" });
  } else if (deviceIds.length >= 2 && canAddOwnedBoard(deviceIds.length, max)) {
    pages.push({ key: ADD_BOARD_PAGE_KEY, kind: "add" });
  }

  return pages;
}

/**
 * The dock's primary action belongs to a board page only. On the "Add a board" page (and with
 * no page) the dock shows no action, so no tab ever shows an add action in the dock.
 */
export function dockActionDeviceId(page: HomePage | undefined): string | null {
  return page?.kind === "board" ? page.deviceId : null;
}

/** Whether the settings offer "Add a board": always while the account is below the cap. */
export function showsAddBoard(boardCount: number, max = MAX_OWNED_BOARDS) {
  return canAddOwnedBoard(boardCount, max);
}

/** The page indicator's spoken value, e.g. "Board 2 of 3" or "Add a board". */
export function homePageIndicatorValue(pages: readonly HomePage[], index: number) {
  const page = pages[index];
  if (!page) {
    return "";
  }

  if (page.kind === "add") {
    return page.finishes ? "Finish your setup" : "Add a board";
  }

  const boardPages = pages.filter((candidate) => candidate.kind === "board");
  return `Board ${boardPages.indexOf(page) + 1} of ${boardPages.length}`;
}

/** Height of the reviewer-preview link under the pages ("Sample board · Preview details and exit"). */
export const HOME_REVIEWER_LINK_HEIGHT = 44;
/** Height of the "Reconnect board" / "View recovery" button a dock page adds when its board is offline. */
export const HOME_RECOVERY_BUTTON_HEIGHT = 56;
/** Room under a page on the plain Home: the dots (or nothing) plus the gap above the dock. */
const HOME_BASE_BOTTOM_RESERVE = 38;

/**
 * Every Home page has the same minimum height: the screen minus the top inset, the dock and what
 * sits under the pages. The reviewer link takes its whole 44 points on top of the base reserve, so
 * the link ends above the dock. With one board and no reviewer preview this is the original 38.
 */
export function homePageMinHeight(input: {
  windowHeight: number;
  topInset: number;
  spaceAboveTabs: number;
  reviewerPreview: boolean;
}) {
  const reserve = HOME_BASE_BOTTOM_RESERVE + (input.reviewerPreview ? HOME_REVIEWER_LINK_HEIGHT : 0);
  return input.windowHeight - input.topInset - input.spaceAboveTabs - reserve;
}

/**
 * The minimum height a dock page's design gets. An offline page's recovery button comes out of the
 * page's flexible space, so that page is no taller than the others and the pager (as tall as its
 * tallest page) keeps the dots and the reviewer link above the dock.
 */
export function homeDesignMinHeight(pageMinHeight: number, showsRecovery: boolean) {
  return showsRecovery ? pageMinHeight - HOME_RECOVERY_BUTTON_HEIGHT : pageMinHeight;
}

/** The page indicator is shown only once there is more than one page. */
export function showsHomePageDots(pages: readonly HomePage[]) {
  return pages.length > 1;
}

/**
 * The page on screen: the page the user last settled on while it still exists, else the page of
 * the active board, else the first page.
 */
export function homePageIndex(pages: readonly HomePage[], visibleKey: string | null, activeDeviceId: string | null) {
  if (pages.length === 0) {
    return 0;
  }

  const visible = visibleKey === null ? -1 : pages.findIndex((page) => page.key === visibleKey);
  if (visible >= 0) {
    return visible;
  }

  const active = activeDeviceId === null ? -1 : pages.findIndex((page) => page.kind === "board" && page.deviceId === activeDeviceId);
  return active >= 0 ? active : 0;
}

/** The page a scroll offset rests on, clamped to the pages that exist. */
export function homePageIndexAtOffset(offset: number, pageWidth: number, pageCount: number) {
  if (pageCount <= 0 || !(pageWidth > 0) || !Number.isFinite(offset)) {
    return 0;
  }

  return Math.min(pageCount - 1, Math.max(0, Math.round(offset / pageWidth)));
}

/** Whether a scroll offset sits on a page edge (the pager has come to rest there). */
export function isHomePageAligned(offset: number, pageWidth: number, tolerance = 1.5) {
  if (!(pageWidth > 0) || !Number.isFinite(offset)) {
    return true;
  }

  return Math.abs(offset - Math.round(offset / pageWidth) * pageWidth) <= tolerance;
}

/**
 * What settling on a page means for the selected board: a board page selects its board, the
 * "Add a board" page keeps the selection (settings, history and the accent stay on the last
 * board looked at).
 */
export function activeDeviceIdForSettledPage(page: HomePage | undefined, currentActiveDeviceId: string | null) {
  return page?.kind === "board" ? page.deviceId : currentActiveDeviceId;
}

// ---------------------------------------------------------------------------------------------
// Starting setup for another board
// ---------------------------------------------------------------------------------------------

export const BOARD_CAP_MESSAGE = `One account can have up to ${MAX_OWNED_BOARDS} boards. Remove a board in its settings to add another.`;

export type BoardSetupStart =
  /** A claimed board that is not finished yet: open setup on it, keep its local session. */
  | { kind: "resume"; deviceId: string }
  /** The account is at the cap: say so, start nothing. */
  | { kind: "at_cap" }
  /** Clear any leftover local session and start setup for a new board. */
  | { kind: "start_new" };

/**
 * What "Add a board" does. A claimed board that is still being set up is listed only while its
 * local onboarding session exists, so clearing that session would make the board vanish: such a
 * board is finished first. It is already counted, so finishing it never goes over the cap.
 */
export function boardSetupStart(input: {
  devices: readonly { id: string; inApp?: boolean; pendingOnboardingFinalization?: boolean }[];
  onboardingDeviceId: string | null;
  onboardingSessionId: string | null;
  max?: number;
}): BoardSetupStart {
  const { devices, onboardingDeviceId, onboardingSessionId } = input;
  if (onboardingSessionId && onboardingDeviceId) {
    const listed = devices.find((device) => device.id === onboardingDeviceId);
    // Not listed yet (claimed, list not refetched) or listed as still finishing.
    if (!listed || listed.pendingOnboardingFinalization) {
      return { deviceId: onboardingDeviceId, kind: "resume" };
    }
  }

  return canAddOwnedBoard(ownedBoardCount(devices), input.max ?? MAX_OWNED_BOARDS) ? { kind: "start_new" } : { kind: "at_cap" };
}
