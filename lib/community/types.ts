// Community (stages C3-C8): the app's own types. Nothing here knows an RPC
// shape; lib/community/community-rpc.ts maps rows into these.

export type BoardVisibility = "private" | "by_request" | "public";

export type CommunityMemberStatus = "active" | "hidden" | "suspended";

/** How the signed-in person stands with another person. */
export type PersonRelation = "self" | "following" | "requested" | "none";

export interface CommunityMe {
  /** False when the backend has no community yet (C1 not applied): the app hides every community entry. */
  available: boolean;
  /** The signed-in person's user id (own row), so own cards and rows are recognised by id. */
  userId: string | null;
  joined: boolean;
  joinedAt: string | null;
  status: CommunityMemberStatus;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  handleChangedAt: string | null;
}

/** The one answer to "show my boards to everyone?". */
export interface BoardChoice {
  answered: boolean;
  shown: boolean;
  /** How many boards the person has. */
  boards: number;
  /** The account has no name yet, so one is asked for with the answer. */
  needsName: boolean;
}

/** A board's grid as the community may show it: a snapshot, never a live device view. */
export interface CommunityBoardGrid {
  /** 21 weeks x 7 days, week 0 = the snapshot's current week. */
  days: boolean[][];
  /** Day index of "today" in week 0 at the time of the snapshot. */
  todayRow: number;
  /** YYYY-MM-DD of the first day of week 0, when known. */
  currentWeekStart: string | null;
}

export interface CommunityBoard {
  boardId: string;
  ownerUserId: string;
  handle: string | null;
  displayName: string;
  avatarUrl: string | null;
  habitName: string | null;
  weeklyTarget: number;
  paletteId: string;
  customPalette: Record<string, string>;
  grid: CommunityBoardGrid | null;
  /** Simple or Goal, from recipe_id. Absent (older backend) means Goal. */
  mode: "simple" | "goal";
  /** The board's own start: Simple counts its layout from it, Goal judges weeks from it. */
  anchorDate: string | null;
  /** The board's dated day log, as sent (parsed by the shared board code). */
  dayLog: unknown;
  /** Under Everyone the hour of its last check-in, elsewhere of its last report. */
  lastActivityAt: string | null;
  /** The hour of its last check-in; only the boards I follow say so. Null: an older backend. */
  lastCheckInAt?: string | null;
  isFollowing: boolean;
  /** In its first week; only Everyone and its search say so. */
  isNew?: boolean;
}

/**
 * A board the caller follows through the community (list_following_boards):
 * the card data plus the caller's own flash settings for it. Polled, never
 * live; no device id.
 */
export interface FollowingBoard extends CommunityBoard {
  flashEnabled: boolean;
  /** As stored; the app checks them against its own lists before use. */
  flashTransition: string | null;
  flashTransitionSpeed: string | null;
  flashDwellSeconds: number | null;
  since: string | null;
}

/** The flash settings a follower can change (set_follow_flash); absent ones stay as they are. */
export interface FollowFlashPatch {
  boardId: string;
  enabled?: boolean;
  transition?: string;
  transitionSpeed?: string;
  dwellSeconds?: number;
}

export interface CommunityPersonSummary {
  userId: string;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  hasPublicBoards: boolean;
  hasRequestBoards: boolean;
  relation: PersonRelation;
}

export interface CommunityPerson extends CommunityPersonSummary {
  publicBoards: CommunityBoard[];
}

export interface FollowingEntry {
  ownerUserId: string;
  handle: string | null;
  displayName: string;
  avatarUrl: string | null;
  status: "following" | "requested";
  /** Null for a pending request: a requester never learns board ids. */
  boardId: string | null;
  flashEnabled: boolean;
  /** "legacy" when the follow came from a share code. */
  source: "legacy" | "community";
  since: string | null;
  /** I picked boards of this person: one they add later isn't followed by itself. The same on all of their entries. */
  onlyThese: boolean;
}

/** The answer to following some boards of a person. */
export interface FollowedBoards {
  status: FollowStatus;
  /** How many of them are followed now: one can have been hidden meanwhile. Null when nothing was followed. */
  followed: number | null;
}

export interface FollowerEntry {
  followerUserId: string;
  handle: string | null;
  displayName: string;
  avatarUrl: string | null;
  boardId: string | null;
  /** "legacy" for a share-code connection, "community" otherwise. */
  source: "legacy" | "community";
  since: string | null;
  /** They picked these boards of mine. The same on all of their entries. */
  onlyThese: boolean;
}

export interface IncomingRequest {
  requesterUserId: string;
  handle: string | null;
  displayName: string;
  avatarUrl: string | null;
  /** Made with a share code (the old flow). */
  viaShareCode: boolean;
  /** The board the code named (legacy_board_id), or null. */
  legacyBoardId: string | null;
  /** Whether the requester has joined the community, when the server says; null when it doesn't. */
  requesterJoined: boolean | null;
  createdAt: string | null;
}

/** Someone to report, carried in memory from the page that opened Report (never in the URL). */
export interface ReportTarget {
  userId: string;
  displayName: string;
  handle: string | null;
}

export interface BlockedPerson {
  userId: string;
  handle: string | null;
  displayName: string;
  blockedAt: string | null;
}

export type ReportReason =
  | "spam"
  | "harassment"
  | "hate"
  | "sexual_content"
  | "violence"
  | "self_harm"
  | "impersonation"
  | "underage"
  | "other";

export type FollowStatus =
  | "following"
  | "requested"
  | "following_and_requested"
  | "rate_limited"
  | "join_required"
  | "name_not_allowed"
  | "following_limit"
  | "request_limit"
  | "unavailable";

export type ProfileStatus =
  | "ok"
  | "rate_limited"
  | "unavailable"
  | "not_joined"
  | "handle_invalid"
  | "handle_unavailable"
  | "handle_change_too_soon"
  | "display_name_invalid"
  | "display_name_unavailable"
  /** The server wants the 18+ confirmation (join_community p_age_confirmed). */
  | "age_required"
  /** A status this app does not know yet. */
  | "unknown";

export interface ProfileResult {
  status: ProfileStatus;
  handle: string | null;
  displayName: string | null;
  handleChangedAt: string | null;
}

export interface EveryoneCursor {
  beforeActivity: string;
  beforeBoardId: string;
}

export interface EveryonePage {
  boards: CommunityBoard[];
  nextCursor: EveryoneCursor | null;
}

/** What a failed community call means to the person. */
export type CommunityProblemKind =
  | "offline"
  | "rate_limited"
  | "request_gone"
  | "signed_out"
  | "suspended"
  | "join_required"
  | "not_found"
  | "error";

export interface CommunityProblem {
  kind: CommunityProblemKind;
  title: string;
  body: string;
  canRetry: boolean;
}
