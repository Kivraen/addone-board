// The community in demo mode: the same calls as the cloud backend, answered
// from store/community-demo-store.ts with the database's rules (blocks cut
// both ways, a requester sees no board, going public approves requests,
// leaving makes every board private).

import { buildDayLookup, resolveBoardMode } from "@/lib/board";
import { addLocalDays } from "@/lib/board-layout";
import { encodeDayLog } from "@/lib/board-recipe";
import { CELEBRATION_TRANSITION_OPTIONS } from "@/lib/celebration-transitions";
import { runtimeConfig } from "@/lib/env";
import { sampleProfile } from "@/lib/sample-profile";
import { useAddOneStore } from "@/store/addone-store";
import { useCommunityDemoStore } from "@/store/community-demo-store";

import type { AddOneDevice } from "@/types/addone";

import type { CommunityBackend } from "./backend";
import { communityRpc, isPendingRpc, UNAVAILABLE_COMMUNITY } from "./community-rpc";
import type { DemoCommunityState, DemoPerson } from "./demo-community";
import { DEMO_ME_USER_ID } from "./demo-community";
import { cleanDisplayName, handleChangeAvailableOn, normalizeHandleInput, validateDisplayName, validateHandle } from "./rules";
import type {
  CommunityBoard,
  CommunityPersonSummary,
  FollowingBoard,
  FollowStatus,
  PersonRelation,
  ProfileResult,
} from "./types";

const DEMO_PAGE_SIZE = 4;
/** As many days as a board shows: 21 columns of eight. */
const LOGGED_DAYS = 168;
const RESERVED = new Set(["addone", "admin", "support", "official", "everyone", "taken"]);

function wait(ms = 260) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function store() {
  return useCommunityDemoStore.getState();
}

function read() {
  return store().state;
}

function write(updater: (state: DemoCommunityState) => DemoCommunityState) {
  store().update(updater);
}

/** Applies the URL simulation to a call: "reads" fail or hang, "actions" hit limits. */
async function gate(kind: "me" | "read" | "list" | "action") {
  const simulation = store().simulation;
  if (simulation === "loading" && (kind === "read" || kind === "list")) {
    await new Promise(() => undefined);
  }
  await wait();
  if (simulation === "offline") {
    throw new Error("Network request failed");
  }
  if (simulation === "error" && (kind === "read" || kind === "list")) {
    throw new Error("Demo error");
  }
  if (simulation === "rate_limited" && kind === "list") {
    throw Object.assign(new Error("rate_limited"), { code: "54000" });
  }
}

function isBlocked(state: DemoCommunityState, userId: string) {
  return state.blocked.some((entry) => entry.userId === userId);
}

function person(state: DemoCommunityState, userId: string) {
  return state.people.find((entry) => entry.userId === userId) ?? null;
}

function relationTo(state: DemoCommunityState, userId: string): PersonRelation {
  if (userId === DEMO_ME_USER_ID) return "self";
  if (state.follows.some((follow) => follow.ownerUserId === userId)) return "following";
  return "none";
}

function toBoard(state: DemoCommunityState, owner: DemoPerson, boardIndex: number): CommunityBoard {
  const board = owner.boards[boardIndex];
  return {
    boardId: board.boardId,
    ownerUserId: owner.userId,
    handle: owner.handle,
    displayName: owner.displayName,
    avatarUrl: owner.avatarUrl,
    habitName: board.habitName,
    weeklyTarget: board.weeklyTarget,
    paletteId: board.paletteId,
    customPalette: {},
    grid: { days: board.days, todayRow: board.todayRow, currentWeekStart: board.currentWeekStart },
    mode: board.mode,
    anchorDate: board.anchorDate,
    dayLog: board.dayLog,
    lastActivityAt: board.lastActivityAt,
    isFollowing: state.follows.some((follow) => follow.boardId === board.boardId),
    isNew: board.isNew,
  };
}

/** A board of the sample's own person, as others see it. */
function myBoard(state: DemoCommunityState, device: AddOneDevice): CommunityBoard {
  const isLit = buildDayLookup(device);
  const days = Object.fromEntries(Array.from({ length: LOGGED_DAYS }, (_, back) => addLocalDays(device.logicalToday, -back)).map((day) => [day, isLit(day)]));
  return {
    boardId: device.boardId ?? device.id,
    ownerUserId: DEMO_ME_USER_ID,
    handle: state.me.handle,
    displayName: state.me.displayName ?? "You",
    avatarUrl: sampleProfile.current.avatarUrl,
    habitName: device.name,
    weeklyTarget: device.weeklyTarget,
    paletteId: device.paletteId,
    customPalette: device.customPalette ?? {},
    grid: { days: device.days, todayRow: device.today.dayIndex, currentWeekStart: device.dateGrid?.[0]?.[0] ?? "" },
    mode: resolveBoardMode(device),
    anchorDate: device.anchorDate ?? null,
    dayLog: encodeDayLog({ days, end: device.logicalToday, n: LOGGED_DAYS }),
    lastActivityAt: device.lastSnapshotAt ?? null,
    isFollowing: false,
  };
}

function summary(state: DemoCommunityState, entry: DemoPerson): CommunityPersonSummary {
  return {
    userId: entry.userId,
    handle: entry.handle,
    displayName: entry.displayName,
    avatarUrl: entry.avatarUrl,
    hasPublicBoards: entry.boards.some((board) => board.visibility === "public"),
    hasRequestBoards: entry.boards.some((board) => board.visibility === "by_request"),
    relation: relationTo(state, entry.userId),
  };
}

function listable(state: DemoCommunityState, entry: DemoPerson, allowHidden: boolean) {
  return !isBlocked(state, entry.userId) && (entry.status === "active" || (allowHidden && entry.status === "hidden"));
}

function profileResult(status: ProfileResult["status"], state?: DemoCommunityState): ProfileResult {
  return {
    status,
    handle: state?.me.handle ?? null,
    displayName: state?.me.displayName ?? null,
    handleChangedAt: state?.me.handleChangedAt ?? null,
  };
}

function checkProfile(state: DemoCommunityState, handle: string, displayName: string): ProfileResult["status"] {
  if (validateHandle(handle)) return "handle_invalid";
  const normalized = normalizeHandleInput(handle);
  if (RESERVED.has(normalized) || state.people.some((entry) => entry.handle === normalized)) return "handle_unavailable";
  if (validateDisplayName(displayName)) return "display_name_invalid";
  return "ok";
}

/** `only`: exactly these boards. Null: the whole person. */
async function followSome(userId: string, only: string[] | null): Promise<FollowStatus> {
  await gate("action");
  const simulation = store().simulation;
  if (simulation === "rate_limited") return "rate_limited";
  const state = read();
  if (state.me.status === "suspended") return "join_required";
  const target = person(state, userId);
  if (!target || isBlocked(state, userId) || target.status === "suspended") return "unavailable";
  // Someone who follows me shows me their hidden boards too.
  const followsMe = state.followers.some((entry) => entry.followerUserId === userId);
  const isFollowed = (boardId: string) => state.follows.some((follow) => follow.boardId === boardId);
  const boards = target.boards.filter(
    ({ boardId, visibility }) => (!only || only.includes(boardId)) && (followsMe || visibility === "public" || isFollowed(boardId)),
  );
  if (boards.length === 0) return "unavailable";
  const added = boards.filter((board) => !isFollowed(board.boardId));
  if (added.length > 0 && simulation === "cap") return "following_limit";
  const since = new Date().toISOString();
  // As the server: on, with an animation picked at random for this person.
  const flashTransition = CELEBRATION_TRANSITION_OPTIONS[Math.floor(Math.random() * CELEBRATION_TRANSITION_OPTIONS.length)].id;
  write((current) => ({
    ...current,
    follows: [
      ...current.follows
        .filter((follow) => follow.ownerUserId !== userId || !only || only.includes(follow.boardId))
        .map((follow) => (follow.ownerUserId === userId ? { ...follow, chosen: only !== null } : follow)),
      ...added.map((board) => ({ boardId: board.boardId, ownerUserId: userId, source: "community" as const, flashEnabled: true, flashTransition, since, chosen: only !== null })),
    ],
  }));
  return "following";
}

export const demoCommunityBackend: CommunityBackend = {
  kind: "demo",

  async fetchMe() {
    await gate("me");
    if (!runtimeConfig.demoCommunityEnabled) return UNAVAILABLE_COMMUNITY;
    const { me } = read();
    return {
      available: true,
      userId: DEMO_ME_USER_ID,
      joined: me.joined,
      joinedAt: me.joinedAt,
      status: me.status,
      handle: me.handle,
      displayName: me.displayName,
      avatarUrl: null,
      handleChangedAt: me.handleChangedAt,
    };
  },

  async fetchBoardChoice() {
    await gate("me");
    const { me } = read();
    // useBoardChoice counts the sample's own boards: there may be none.
    return { answered: me.boardsShown !== null, shown: me.boardsShown === true, boards: 0, needsName: false };
  },

  async setBoardsShown({ shown, displayName }) {
    await gate("action");
    if (store().simulation === "rate_limited") return "rate_limited";
    write((current) => ({
      ...current,
      me: {
        ...current.me,
        boardsShown: shown,
        joined: current.me.joined || shown,
        handle: current.me.handle ?? (shown ? "avamoreno" : null),
        displayName: displayName ?? current.me.displayName ?? "Ava Moreno",
      },
      myBoardVisibility: { "studio-01": shown ? "public" : "private" },
    }));
    return "ok";
  },

  async showAppHabit({ deviceId, displayName }) {
    await gate("action");
    if (store().simulation === "rate_limited") return "rate_limited";
    write((current) => ({
      ...current,
      me: { ...current.me, joined: true, handle: current.me.handle ?? "avamoreno", displayName: displayName ?? current.me.displayName ?? "Ava Moreno" },
      myBoardVisibility: { ...current.myBoardVisibility, [deviceId]: "public" },
    }));
    return "ok";
  },

  async updateProfile(input) {
    await gate("action");
    const state = read();
    if (!state.me.joined) return profileResult("not_joined", state);
    const nextHandle = input.handle ? normalizeHandleInput(input.handle) : state.me.handle ?? "";
    const nextName = input.displayName ?? state.me.displayName ?? "";
    const handleChanges = nextHandle !== state.me.handle;
    if (handleChanges) {
      const status = checkProfile(state, nextHandle, nextName);
      if (status !== "ok") return profileResult(status, state);
      if (handleChangeAvailableOn(state.me.handleChangedAt)) return profileResult("handle_change_too_soon", state);
    } else if (validateDisplayName(nextName)) {
      return profileResult("display_name_invalid", state);
    }
    write((current) => ({
      ...current,
      me: {
        ...current.me,
        handle: nextHandle,
        displayName: cleanDisplayName(nextName),
        handleChangedAt: handleChanges ? new Date().toISOString() : current.me.handleChangedAt,
      },
    }));
    return profileResult("ok", read());
  },

  async fetchBoardVisibility(deviceIds) {
    await gate("me");
    const state = read();
    return Object.fromEntries(
      deviceIds.map((deviceId) => [deviceId, { boardId: deviceId, visibility: state.myBoardVisibility[deviceId] ?? "private" }]),
    );
  },

  async setBoardVisibility({ deviceId, visibility }) {
    await gate("action");
    const state = read();
    if (visibility !== "private" && (!state.me.joined || state.me.status === "suspended")) {
      throw new Error("join_required");
    }
    write((current) => ({ ...current, myBoardVisibility: { ...current.myBoardVisibility, [deviceId]: visibility } }));
    return { visibility };
  },

  async removeAllBoardFollowers(deviceId) {
    await gate("action");
    const removed = read().followers.filter((entry) => entry.boardId === deviceId).length;
    write((current) => ({ ...current, followers: current.followers.filter((entry) => entry.boardId !== deviceId) }));
    return removed;
  },

  async fetchBoardFlash(deviceIds) {
    await gate("me");
    const state = read();
    // As the cloud: no switch while the function that sets it is not in use.
    if (isPendingRpc(communityRpc.setBoardFlashForFollowers.name)) {
      return Object.fromEntries(deviceIds.map((deviceId) => [deviceId, null]));
    }
    return Object.fromEntries(deviceIds.map((deviceId) => [deviceId, state.myBoardFlash?.[deviceId] ?? true]));
  },

  async setBoardFlashForFollowers({ boardId, enabled }) {
    await gate("action");
    // As the server: flash_setting_changes_per_hour, then rate_limited (54000).
    if (store().simulation === "rate_limited") {
      throw Object.assign(new Error("rate_limited"), { code: "54000" });
    }
    // Demo board ids are the device ids.
    write((current) => ({ ...current, myBoardFlash: { ...(current.myBoardFlash ?? {}), [boardId]: enabled } }));
    return enabled;
  },

  follow: (userId) => followSome(userId, null),

  async followBoards({ boardIds, userId }) {
    const status = await followSome(userId, boardIds);
    return { status, followed: status === "following" ? read().follows.filter((follow) => boardIds.includes(follow.boardId)).length : null };
  },

  async unfollow(ownerUserId) {
    await gate("action");
    write((current) => ({
      ...current,
      follows: current.follows.filter((follow) => follow.ownerUserId !== ownerUserId),
    }));
  },

  async removeFollower(followerUserId) {
    await gate("action");
    write((current) => ({ ...current, followers: current.followers.filter((entry) => entry.followerUserId !== followerUserId) }));
  },

  async setFollowFlash({ boardId, enabled, transition, transitionSpeed, dwellSeconds }) {
    await gate("action");
    if (store().simulation === "rate_limited") {
      throw Object.assign(new Error("rate_limited"), { code: "54000" });
    }
    const existing = read().follows.find((follow) => follow.boardId === boardId);
    if (!existing) {
      throw new Error("Follow not found.");
    }
    write((current) => ({
      ...current,
      follows: current.follows.map((follow) =>
        follow.boardId === boardId
          ? {
              ...follow,
              flashEnabled: enabled ?? follow.flashEnabled,
              flashTransition: transition ?? follow.flashTransition,
              flashTransitionSpeed: transitionSpeed ?? follow.flashTransitionSpeed,
              flashDwellSeconds: dwellSeconds ?? follow.flashDwellSeconds,
            }
          : follow,
      ),
    }));
    return enabled ?? existing.flashEnabled;
  },

  // As list_following_boards: community follows only (share-code boards stay
  // on the shared-board read), newest follow first, activity to the hour.
  async listFollowingBoards() {
    await gate("list");
    const state = read();
    return [...state.follows]
      .filter((follow) => follow.source === "community" && !isBlocked(state, follow.ownerUserId))
      .sort((left, right) => right.since.localeCompare(left.since) || left.boardId.localeCompare(right.boardId))
      .flatMap((follow): FollowingBoard[] => {
        const owner = person(state, follow.ownerUserId);
        const index = owner ? owner.boards.findIndex((entry) => entry.boardId === follow.boardId) : -1;
        if (!owner || index < 0) return [];
        const board = toBoard(state, owner, index);
        const hour = board.lastActivityAt ? new Date(Math.floor(Date.parse(board.lastActivityAt) / 3_600_000) * 3_600_000).toISOString() : null;
        return [{
          ...board,
          lastActivityAt: hour,
          lastCheckInAt: hour,
          isFollowing: true,
          flashEnabled: follow.flashEnabled,
          flashTransition: follow.flashTransition ?? null,
          flashTransitionSpeed: follow.flashTransitionSpeed ?? null,
          flashDwellSeconds: follow.flashDwellSeconds ?? null,
          since: follow.since,
        }];
      });
  },

  async listFollowing() {
    await gate("list");
    const state = read();
    const following = state.follows.map((follow) => {
      const owner = person(state, follow.ownerUserId);
      const theirs = state.follows.filter((entry) => entry.ownerUserId === follow.ownerUserId);
      return {
        ownerUserId: follow.ownerUserId,
        handle: owner?.handle ?? null,
        displayName: owner?.displayName ?? "AddOne User",
        avatarUrl: owner?.avatarUrl ?? null,
        status: "following" as const,
        boardId: follow.boardId,
        flashEnabled: follow.flashEnabled,
        source: follow.source,
        since: follow.since,
        onlyThese: theirs.some((entry) => entry.chosen) || theirs.every((entry) => entry.source === "legacy"),
      };
    });
    return following;
  },

  async listFollowers() {
    await gate("list");
    const state = read();
    return state.followers.map((entry) => {
      const follower = person(state, entry.followerUserId);
      return {
        followerUserId: entry.followerUserId,
        handle: follower?.handle ?? null,
        displayName: follower?.displayName ?? "AddOne User",
        avatarUrl: follower?.avatarUrl ?? null,
        boardId: entry.boardId,
        source: entry.source,
        since: entry.since,
        onlyThese: entry.source === "legacy",
      };
    });
  },

  async listFollowerBoards() {
    await gate("list");
    const state = read();
    const followers = new Set(state.followers.map((entry) => entry.followerUserId));
    return state.people
      .filter((entry) => followers.has(entry.userId) && !isBlocked(state, entry.userId))
      .flatMap((entry) => entry.boards.map((_, index) => toBoard(state, entry, index)));
  },

  async block(userId) {
    await gate("action");
    write((current) => ({
      ...current,
      blocked: current.blocked.some((entry) => entry.userId === userId)
        ? current.blocked
        : [{ userId, blockedAt: new Date().toISOString() }, ...current.blocked],
      follows: current.follows.filter((follow) => follow.ownerUserId !== userId),
      followers: current.followers.filter((entry) => entry.followerUserId !== userId),
    }));
  },

  async unblock(userId) {
    await gate("action");
    write((current) => ({ ...current, blocked: current.blocked.filter((entry) => entry.userId !== userId) }));
  },

  async listBlocked() {
    await gate("list");
    const state = read();
    return state.blocked.map((entry) => {
      const blocked = person(state, entry.userId);
      return {
        userId: entry.userId,
        handle: blocked?.handle ?? null,
        displayName: blocked?.displayName ?? "AddOne User",
        blockedAt: entry.blockedAt,
      };
    });
  },

  async report(input) {
    await gate("action");
    if (store().simulation === "rate_limited") return "rate_limited";
    write((current) => ({ ...current, reports: [...current.reports, input] }));
    return "ok";
  },

  async listEveryone(cursor) {
    await gate("list");
    const state = read();
    const boards = state.people
      .filter((entry) => listable(state, entry, false))
      .flatMap((entry) =>
        entry.boards.map((board, index) => ({ board, index, entry })).filter(({ board }) => board.visibility === "public"),
      )
      .map(({ entry, index }) => toBoard(state, entry, index))
      .sort((left, right) =>
        Number(right.isFollowing) - Number(left.isFollowing) ||
        (right.lastActivityAt ?? "").localeCompare(left.lastActivityAt ?? "") || right.boardId.localeCompare(left.boardId),
      );
    const start = cursor
      ? boards.findIndex((board) => board.boardId === cursor.beforeBoardId) + 1
      : 0;
    const page = boards.slice(start, start + DEMO_PAGE_SIZE);
    const last = page[page.length - 1];
    const nextCursor =
      start + DEMO_PAGE_SIZE < boards.length && last?.lastActivityAt
        ? { beforeActivity: last.lastActivityAt, beforeBoardId: last.boardId }
        : null;
    return { boards: page, nextCursor };
  },

  async searchBoards(query) {
    await gate("list");
    const state = read();
    const wanted = query.replace(/^@+/, "").toLowerCase();
    const texts = (board: CommunityBoard) => (query.startsWith("@") ? [] : [board.displayName, board.habitName]);
    return state.people
      .filter((entry) => listable(state, entry, false))
      .flatMap((entry) =>
        entry.boards.flatMap((board, index) => (board.visibility === "public" ? [toBoard(state, entry, index)] : [])),
      )
      .filter((board) => board.handle?.startsWith(wanted) || texts(board).some((text) => text?.toLowerCase().includes(wanted)));
  },

  async getPerson(handle) {
    await gate("read");
    const state = read();
    const normalized = handle.trim().replace(/^@/, "").toLowerCase();
    if (state.me.joined && normalized === state.me.handle) {
      const mine = useAddOneStore.getState().devices.filter((device) => state.myBoardVisibility[device.id] === "public").map((device) => myBoard(state, device));
      return {
        userId: DEMO_ME_USER_ID,
        handle: normalized,
        displayName: state.me.displayName ?? "You",
        avatarUrl: sampleProfile.current.avatarUrl,
        hasPublicBoards: mine.length > 0,
        hasRequestBoards: false,
        relation: "self",
        publicBoards: mine,
      };
    }
    const entry = state.people.find((candidate) => candidate.handle === normalized);
    if (!entry || !listable(state, entry, true)) return null;
    return {
      ...summary(state, entry),
      publicBoards: entry.boards
        .map((board, index) => ({ board, index }))
        .filter(({ board }) => board.visibility === "public")
        .map(({ index }) => toBoard(state, entry, index)),
    };
  },
};
