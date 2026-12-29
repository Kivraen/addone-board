// Every piece of knowledge about the community RPCs (C1,
// supabase/migrations/20261215*.sql) lives in this file: names, argument
// names, and how each answer becomes an app type. Nothing else in the app
// reads an RPC row.
//
// The mappers are tolerant on purpose. The C1 SQL is still being hardened
// (Docs/plans/community-v1-design.md, security findings), so answers may lose
// fields: device ids, time zones, settings and raw avatar URLs are never read
// here, and a missing field becomes a safe default, never a crash. Only the
// identifiers the app acts on (user ids, board ids, handles) are required;
// a row without them is dropped.
//
// Pure: no Supabase import. lib/community/cloud-backend.ts runs these specs.

import type {
  BlockedPerson,
  BoardChoice,
  BoardVisibility,
  CommunityBoard,
  CommunityBoardGrid,
  CommunityMe,
  CommunityMemberStatus,
  CommunityPerson,
  EveryoneCursor,
  EveryonePage,
  FollowerEntry,
  FollowFlashPatch,
  FollowingBoard,
  FollowingEntry,
  FollowStatus,
  FollowedBoards,
  PersonRelation,
  ProfileResult,
  ProfileStatus,
  ReportReason,
} from "./types";

type Row = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Field readers
// ---------------------------------------------------------------------------

function asRow(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : null;
}

function asRows(value: unknown): Row[] {
  if (Array.isArray(value)) {
    return value.map(asRow).filter((row): row is Row => row !== null);
  }
  const single = asRow(value);
  return single ? [single] : [];
}

function text(row: Row, key: string): string | null {
  const value = row[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function bool(row: Row, key: string, fallback = false): boolean {
  const value = row[key];
  return typeof value === "boolean" ? value : fallback;
}

function int(row: Row, key: string): number | null {
  const value = row[key];
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(numeric) ? Math.round(numeric) : null;
}

/**
 * Another person's avatar. The server (community_avatar_url) answers only
 * with this project's own storage path for that person, or null. The app
 * adds no trust of its own: it shows exactly that path, and anything that is
 * not that shape becomes null, so the screen shows initials.
 *
 *   <supabase url>/storage/v1/object/public/profile-avatars/<user id>/avatar[?v=<digits>]
 */
let avatarOrigin: string | null = null;

/** The project origin avatars must come from (the Supabase URL). Set once by the cloud backend. */
export function configureCommunityAvatarOrigin(origin: string | null) {
  avatarOrigin = origin ? origin.replace(/\/+$/, "").toLowerCase() : null;
}

export function safeAvatarUrl(value: unknown, userId?: string | null): string | null {
  if (typeof value !== "string" || !avatarOrigin) return null;
  const url = value.trim();
  const match = url.match(/^(https:\/\/[^/\s?#]+)\/storage\/v1\/object\/public\/profile-avatars\/([0-9a-zA-Z-]+)\/avatar(\?v=\d+)?$/);
  if (!match || match[1].toLowerCase() !== avatarOrigin) {
    return null;
  }
  if (userId && match[2].toLowerCase() !== userId.toLowerCase()) {
    return null;
  }
  return url;
}

function displayNameOf(row: Row, key = "display_name") {
  return text(row, key) ?? "AddOne User";
}

function relationOf(value: unknown): PersonRelation {
  return value === "self" || value === "following" || value === "requested" ? value : "none";
}

const MEMBER_STATUSES: CommunityMemberStatus[] = ["active", "hidden", "suspended"];

function memberStatusOf(value: unknown): CommunityMemberStatus {
  return MEMBER_STATUSES.includes(value as CommunityMemberStatus) ? (value as CommunityMemberStatus) : "active";
}

const FOLLOW_STATUSES: FollowStatus[] = [
  "following",
  "requested",
  "following_and_requested",
  "rate_limited",
  "join_required",
  "name_not_allowed",
  "following_limit",
  "request_limit",
  "unavailable",
];

const PROFILE_STATUSES: ProfileStatus[] = [
  "ok",
  "rate_limited",
  "unavailable",
  "not_joined",
  "handle_invalid",
  "handle_unavailable",
  "handle_change_too_soon",
  "display_name_invalid",
  "display_name_unavailable",
];

function parseGrid(boardDays: unknown, todayRow: unknown, currentWeekStart: unknown): CommunityBoardGrid | null {
  if (!Array.isArray(boardDays) || boardDays.length !== 21) return null;
  const days: boolean[][] = [];
  for (const week of boardDays) {
    if (!Array.isArray(week) || week.length !== 7) return null;
    days.push(week.map((day) => day === true || day === 1));
  }
  const row = typeof todayRow === "number" ? todayRow : typeof todayRow === "string" ? Number(todayRow) : NaN;
  if (!Number.isInteger(row) || row < 0 || row > 6) return null;
  const weekStart = typeof currentWeekStart === "string" && /^\d{4}-\d{2}-\d{2}/.test(currentWeekStart)
    ? currentWeekStart.slice(0, 10)
    : null;
  return { days, todayRow: row, currentWeekStart: weekStart };
}

function localDateOf(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function paletteCustomOf(value: unknown): Record<string, string> {
  const row = asRow(value);
  if (!row) return {};
  const palette: Record<string, string> = {};
  for (const [key, color] of Object.entries(row)) {
    if (typeof color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(color)) {
      palette[key] = color;
    }
  }
  return palette;
}

/** One public board row (Everyone, or a person's public_boards item). */
export function mapBoardRow(row: Row, owner?: { userId: string; handle: string | null; displayName: string; avatarUrl: string | null }): CommunityBoard | null {
  const boardId = text(row, "board_id");
  const ownerUserId = owner?.userId ?? text(row, "owner_user_id");
  if (!boardId || !ownerUserId) return null;
  const target = int(row, "weekly_target");
  return {
    boardId,
    ownerUserId,
    handle: owner?.handle ?? text(row, "handle"),
    displayName: owner?.displayName ?? displayNameOf(row),
    avatarUrl: owner ? owner.avatarUrl : safeAvatarUrl(row.avatar_url, ownerUserId),
    habitName: text(row, "habit_name"),
    weeklyTarget: target && target >= 1 && target <= 7 ? target : 3,
    paletteId: text(row, "palette_preset") ?? "classic",
    customPalette: paletteCustomOf(row.palette_custom),
    grid: parseGrid(row.board_days, row.today_row, row.current_week_start),
    // Board modes (m2_community_reads_modes: recipe_id, day_log, anchor_date).
    // A backend without them sends none, and the card draws as Goal.
    mode: row.recipe_id === "simple" ? "simple" : "goal",
    anchorDate: localDateOf(row.anchor_date),
    dayLog: row.day_log ?? null,
    lastActivityAt: text(row, "last_activity_at"),
    isFollowing: bool(row, "is_following"),
    isNew: bool(row, "is_new"),
  };
}

// ---------------------------------------------------------------------------
// Own profile (a table read, not an RPC: the caller's own row)
// ---------------------------------------------------------------------------

export const OWN_PROFILE_COLUMNS =
  "user_id, username, display_name, avatar_url, community_joined_at, community_status, handle_changed_at";

export function mapOwnProfile(value: unknown): CommunityMe {
  const row = asRow(value);
  if (!row) {
    return {
      available: true,
      userId: null,
      joined: false,
      joinedAt: null,
      status: "active",
      handle: null,
      displayName: null,
      avatarUrl: null,
      handleChangedAt: null,
    };
  }
  const joinedAt = text(row, "community_joined_at");
  return {
    available: true,
    userId: text(row, "user_id"),
    joined: Boolean(joinedAt),
    joinedAt,
    status: memberStatusOf(row.community_status),
    handle: text(row, "username"),
    displayName: text(row, "display_name"),
    avatarUrl: safeAvatarUrl(row.avatar_url, text(row, "user_id")),
    handleChangedAt: text(row, "handle_changed_at"),
  };
}

/** The community columns are missing: C1 is not applied to this backend. */
export function isCommunityMissingError(error: unknown) {
  const row = asRow(error);
  const message = [row?.code, row?.message].filter((part) => typeof part === "string").join(" ");
  return /42703|PGRST202|PGRST204|community_joined_at|could not find the function|does not exist/i.test(message);
}

export const UNAVAILABLE_COMMUNITY: CommunityMe = {
  available: false,
  userId: null,
  joined: false,
  joinedAt: null,
  status: "active",
  handle: null,
  displayName: null,
  avatarUrl: null,
  handleChangedAt: null,
};

// ---------------------------------------------------------------------------
// RPC specs
// ---------------------------------------------------------------------------

export interface RpcSpec<Input, Output> {
  name: string;
  args: (input: Input) => Record<string, unknown>;
  map: (data: unknown, input: Input) => Output;
}

function spec<Input, Output>(value: RpcSpec<Input, Output>) {
  return value;
}

function statusOf<T extends string>(data: unknown, allowed: T[], fallback: T): T {
  const row = asRow(data);
  const status = row?.status;
  return allowed.includes(status as T) ? (status as T) : fallback;
}

function profileStatusOf(value: unknown): ProfileStatus {
  if (PROFILE_STATUSES.includes(value as ProfileStatus)) return value as ProfileStatus;
  // The age refusal's exact name comes with the cloud builder's change.
  if (typeof value === "string" && /age/i.test(value)) return "age_required";
  return value === undefined || value === null ? "unavailable" : "unknown";
}

function mapProfileResult(data: unknown): ProfileResult {
  const row = asRow(data) ?? {};
  return {
    status: profileStatusOf(row.status),
    handle: text(row, "handle"),
    displayName: text(row, "display_name"),
    handleChangedAt: text(row, "handle_changed_at"),
  };
}

const okOnly = (data: unknown) => {
  const row = asRow(data);
  return { ok: !row || row.status === undefined || row.status === "ok" || row.status === "approved" };
};

/** The server's community switch. A server without the switch has no community. */
export const communitySwitch = {
  name: "community_enabled",
  isOn: (answer: { data: unknown; error: unknown }) => !answer.error && answer.data === true,
};

export const communityRpc = {
  getMyBoardChoice: spec<void, BoardChoice>({
    name: "get_my_board_choice",
    args: () => ({}),
    map: (data) => {
      const row = asRow(data) ?? {};
      return {
        // Unreadable means already answered: never ask on a guess.
        answered: bool(row, "answered", true),
        shown: bool(row, "shown"),
        boards: Math.max(0, int(row, "boards") ?? 0),
        needsName: bool(row, "needs_name"),
      };
    },
  }),

  setMyBoardsShown: spec<{ shown: boolean; displayName: string | null }, ProfileResult>({
    name: "set_my_boards_shown",
    args: (input) => ({ p_shown: input.shown, p_display_name: input.displayName }),
    map: mapProfileResult,
  }),

  showAppHabit: spec<{ deviceId: string; displayName: string | null }, ProfileResult>({
    name: "show_app_habit",
    args: (input) => ({ p_device_id: input.deviceId, p_display_name: input.displayName }),
    map: mapProfileResult,
  }),

  /**
   * The per-board flash switch (devices.flash_for_following), confirmed as
   * the receiving side: "Play flashes on this board from people I follow"
   * (m2_join_age_and_board_flash_switch). Board owner only; counts against
   * flash_setting_changes_per_hour and raises rate_limited past it.
   */
  setBoardFlashForFollowers: spec<{ boardId: string; enabled: boolean }, { enabled: boolean }>({
    name: "set_board_flash_for_followers",
    args: (input) => ({ p_board_id: input.boardId, p_enabled: input.enabled }),
    map: (data, input) => {
      const row = asRow(data) ?? {};
      return { enabled: bool(row, "flash_for_following", bool(row, "enabled", input.enabled)) };
    },
  }),

  updateCommunityProfile: spec<{ handle?: string | null; displayName?: string | null }, ProfileResult>({
    name: "update_community_profile",
    args: (input) => ({ p_handle: input.handle ?? null, p_display_name: input.displayName ?? null }),
    map: mapProfileResult,
  }),

  setBoardVisibility: spec<{ deviceId: string; visibility: BoardVisibility }, { visibility: BoardVisibility }>({
    name: "set_board_visibility",
    args: (input) => ({ p_device_id: input.deviceId, p_visibility: input.visibility }),
    map: (data, input) => {
      const row = asRow(data) ?? {};
      const visibility = row.visibility;
      return {
        visibility: visibility === "private" || visibility === "by_request" || visibility === "public" ? visibility : input.visibility,
      };
    },
  }),

  removeAllBoardFollowers: spec<{ deviceId: string }, { removed: number }>({
    name: "remove_all_board_followers",
    args: (input) => ({ p_device_id: input.deviceId }),
    map: (data) => ({ removed: typeof data === "number" ? data : int(asRow(data) ?? {}, "removed") ?? 0 }),
  }),

  followPerson: spec<{ userId: string }, { status: FollowStatus }>({
    name: "follow_person",
    args: (input) => ({ p_user_id: input.userId }),
    map: (data) => ({ status: statusOf(data, FOLLOW_STATUSES, "unavailable") }),
  }),

  /** Exactly these boards of a person: the others are no longer followed, and later ones aren't added. */
  followBoards: spec<{ userId: string; boardIds: string[] }, FollowedBoards>({
    name: "follow_boards",
    args: (input) => ({ p_user_id: input.userId, p_board_ids: input.boardIds }),
    map: (data) => ({ status: statusOf(data, FOLLOW_STATUSES, "unavailable"), followed: int(asRow(data) ?? {}, "followed_boards") }),
  }),

  unfollowPerson: spec<{ ownerUserId: string }, { ok: boolean }>({
    name: "unfollow_person",
    args: (input) => ({ p_owner_user_id: input.ownerUserId }),
    map: okOnly,
  }),

  removeFollower: spec<{ followerUserId: string }, { ok: boolean }>({
    name: "remove_follower",
    args: (input) => ({ p_follower_user_id: input.followerUserId }),
    map: okOnly,
  }),

  /**
   * The follower's flash settings for one community follow (and the only way
   * to change them: the old direct device_memberships update reaches
   * share-code rows only). Only the fields given are sent; the rest stay.
   */
  setFollowFlash: spec<FollowFlashPatch, { boardId: string; flashEnabled: boolean }>({
    name: "set_follow_flash",
    args: (input) => ({
      p_board_id: input.boardId,
      ...(input.enabled === undefined ? {} : { p_enabled: input.enabled }),
      ...(input.transition === undefined ? {} : { p_transition: input.transition }),
      ...(input.transitionSpeed === undefined ? {} : { p_transition_speed: input.transitionSpeed }),
      ...(input.dwellSeconds === undefined ? {} : { p_dwell_seconds: input.dwellSeconds }),
    }),
    map: (data, input) => {
      const row = asRow(data) ?? {};
      return { boardId: text(row, "board_id") ?? input.boardId, flashEnabled: bool(row, "flash_enabled", input.enabled ?? false) };
    },
  }),

  /**
   * Community boards the caller follows (m2_community_reads_modes). No
   * arguments, newest follow first. Not live: the app polls it, at most
   * following_board_reads_per_hour (360) times an hour.
   */
  listFollowingBoards: spec<void, FollowingBoard[]>({
    name: "list_following_boards",
    args: () => ({}),
    map: (data) =>
      asRows(data).flatMap((row): FollowingBoard[] => {
        const board = mapBoardRow(row);
        if (!board) return [];
        const dwell = int(row, "flash_dwell_seconds");
        return [{
          ...board,
          lastCheckInAt: text(row, "last_check_in_at"),
          isFollowing: true,
          flashEnabled: bool(row, "flash_enabled"),
          flashTransition: text(row, "flash_transition"),
          flashTransitionSpeed: text(row, "flash_transition_speed"),
          flashDwellSeconds: dwell && dwell >= 1 && dwell <= 60 ? dwell : null,
          since: text(row, "since"),
        }];
      }),
  }),

  listFollowing: spec<void, FollowingEntry[]>({
    name: "list_following",
    args: () => ({}),
    map: (data) =>
      asRows(data).flatMap((row): FollowingEntry[] => {
        const ownerUserId = text(row, "owner_user_id");
        if (!ownerUserId) return [];
        const status = row.status === "requested" ? "requested" : "following";
        const boardId = status === "following" ? text(row, "board_id") : null;
        if (status === "following" && !boardId) return [];
        return [{
          ownerUserId,
          handle: text(row, "handle"),
          displayName: displayNameOf(row),
          avatarUrl: safeAvatarUrl(row.avatar_url, ownerUserId),
          status,
          boardId,
          flashEnabled: bool(row, "flash_enabled"),
          source: row.source === "legacy" ? "legacy" : "community",
          since: text(row, "since"),
          onlyThese: bool(row, "only_these"),
        }];
      }),
  }),

  listMyFollowers: spec<void, FollowerEntry[]>({
    name: "list_my_followers",
    args: () => ({}),
    map: (data) =>
      asRows(data).flatMap((row): FollowerEntry[] => {
        const followerUserId = text(row, "follower_user_id");
        if (!followerUserId) return [];
        return [{
          followerUserId,
          handle: text(row, "handle"),
          displayName: displayNameOf(row),
          avatarUrl: safeAvatarUrl(row.avatar_url, followerUserId),
          boardId: text(row, "board_id"),
          source: row.source === "legacy" ? "legacy" : "community",
          since: text(row, "since"),
          onlyThese: bool(row, "only_these"),
        }];
      }),
  }),

  /** Boards of the people who follow me: whoever I am followed by shows me theirs. */
  listFollowerBoards: spec<void, CommunityBoard[]>({
    name: "list_follower_boards",
    args: () => ({}),
    map: (data) =>
      asRows(data)
        .map((row) => mapBoardRow(row))
        .filter((board): board is CommunityBoard => board !== null),
  }),

  blockUser: spec<{ userId: string }, { ok: boolean }>({
    name: "block_user",
    args: (input) => ({ p_user_id: input.userId }),
    map: okOnly,
  }),

  unblockUser: spec<{ userId: string }, { ok: boolean }>({
    name: "unblock_user",
    args: (input) => ({ p_user_id: input.userId }),
    map: okOnly,
  }),

  listBlockedUsers: spec<void, BlockedPerson[]>({
    name: "list_blocked_users",
    args: () => ({}),
    map: (data) =>
      asRows(data).flatMap((row): BlockedPerson[] => {
        const userId = text(row, "user_id");
        if (!userId) return [];
        return [{ userId, handle: text(row, "handle"), displayName: displayNameOf(row), blockedAt: text(row, "blocked_at") }];
      }),
  }),

  reportUser: spec<{ userId: string; reason: ReportReason; note: string | null }, { status: "ok" | "rate_limited" }>({
    name: "report_user",
    args: (input) => ({ p_user_id: input.userId, p_reason: input.reason, p_details: input.note?.trim() || null }),
    map: (data) => ({ status: asRow(data)?.status === "rate_limited" ? "rate_limited" : "ok" }),
  }),

  listCommunityBoards: spec<{ cursor: EveryoneCursor | null; pageSize: number }, EveryonePage>({
    name: "list_community_boards",
    args: (input) => ({
      p_before_activity: input.cursor?.beforeActivity ?? null,
      p_before_board_id: input.cursor?.beforeBoardId ?? null,
    }),
    map: (data, input) => {
      const boards = asRows(data)
        .map((row) => mapBoardRow(row))
        .filter((board): board is CommunityBoard => board !== null);
      const last = boards[boards.length - 1];
      const nextCursor =
        boards.length >= input.pageSize && last?.lastActivityAt
          ? { beforeActivity: last.lastActivityAt, beforeBoardId: last.boardId }
          : null;
      return { boards, nextCursor };
    },
  }),

  searchCommunityBoards: spec<{ query: string }, CommunityBoard[]>({
    name: "search_community_boards",
    args: (input) => ({ p_query: input.query }),
    map: (data) =>
      asRows(data)
        .map((row) => mapBoardRow(row))
        .filter((board): board is CommunityBoard => board !== null),
  }),

  getCommunityPerson: spec<{ handle: string }, CommunityPerson | null>({
    name: "get_community_person",
    args: (input) => ({ p_handle: input.handle }),
    map: (data) => {
      const row = asRow(data);
      if (!row) return null;
      const userId = text(row, "user_id");
      const handle = text(row, "handle");
      if (!userId || !handle) return null;
      const owner = { userId, handle, displayName: displayNameOf(row), avatarUrl: safeAvatarUrl(row.avatar_url, userId) };
      const publicBoards = asRows(row.public_boards)
        .map((boardRow) => mapBoardRow(boardRow, owner))
        .filter((board): board is CommunityBoard => board !== null);
      return {
        ...owner,
        hasPublicBoards: publicBoards.length > 0,
        hasRequestBoards: bool(row, "has_request_boards"),
        relation: relationOf(row.relation),
        publicBoards,
      };
    },
  }),
};

// ---------------------------------------------------------------------------
// Own boards' visibility (a table read through devices -> boards, owner only)
// ---------------------------------------------------------------------------

export const OWN_BOARD_VISIBILITY_SELECT = "id, board:boards(id, visibility)";

export function mapOwnBoardVisibility(data: unknown): Record<string, { boardId: string | null; visibility: BoardVisibility }> {
  const result: Record<string, { boardId: string | null; visibility: BoardVisibility }> = {};
  for (const row of asRows(data)) {
    const deviceId = text(row, "id");
    if (!deviceId) continue;
    const board = asRow(Array.isArray(row.board) ? row.board[0] : row.board);
    const visibility = board?.visibility;
    result[deviceId] = {
      boardId: board ? text(board, "id") : null,
      visibility: visibility === "by_request" || visibility === "public" ? visibility : "private",
    };
  }
  return result;
}

/** Every RPC this file relies on, for reconciliation with the SQL. */
export const COMMUNITY_RPC_NAMES = Array.from(new Set(Object.values(communityRpc).map((entry) => entry.name)));

/**
 * Functions the app is written for but does not call yet.
 * - functions: not in supabase/migrations yet.
 * - held: in the migrations, but waiting for its meaning to be confirmed.
 * - args: p_* arguments not in the newest definition yet (sent, with a
 *   fallback only on a missing-function error).
 * tests/community-rules.test.mjs checks every other name and p_* argument
 * against the newest definition in supabase/migrations, and that each list
 * is still true.
 */
export const PENDING_RPC: { functions: string[]; held: string[]; args: Record<string, string[]> } = {
  functions: [],
  held: [],
  args: {},
};

/** The app does not call this function (yet): absent from the migrations, or held. */
export function isPendingRpc(name: string) {
  return PENDING_RPC.functions.includes(name) || PENDING_RPC.held.includes(name);
}

/** The RPC (or this argument list of it) does not exist on this backend yet. */
export function isMissingRpcError(error: unknown) {
  const row = asRow(error);
  const message = [row?.code, row?.message, row?.hint].filter((part) => typeof part === "string").join(" ");
  return /PGRST202|42883|could not find the function|function .* does not exist/i.test(message);
}

// ---------------------------------------------------------------------------
// Owner's flash switch per board (devices.flash_for_following, own rows only)
// ---------------------------------------------------------------------------

export const OWN_BOARD_FLASH_SELECT = "id, board_id, flash_for_following";

/** Device id to the switch, or null where the column is not there. */
export function mapOwnBoardFlash(data: unknown): Record<string, boolean | null> {
  const result: Record<string, boolean | null> = {};
  for (const row of asRows(data)) {
    const deviceId = text(row, "id");
    if (!deviceId) continue;
    result[deviceId] = typeof row.flash_for_following === "boolean" ? row.flash_for_following : null;
  }
  return result;
}
