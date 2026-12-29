import type {
  BlockedPerson,
  BoardChoice,
  BoardVisibility,
  CommunityMe,
  CommunityPerson,
  CommunityBoard,
  EveryoneCursor,
  EveryonePage,
  FollowerEntry,
  FollowFlashPatch,
  FollowingBoard,
  FollowingEntry,
  FollowStatus,
  FollowedBoards,
  ProfileResult,
  ReportReason,
} from "./types";

/** Everything the community screens can ask. Cloud and demo implement the same calls. */
export interface CommunityBackend {
  kind: "cloud" | "demo";
  fetchMe(userId: string): Promise<CommunityMe>;
  fetchBoardChoice(): Promise<BoardChoice>;
  /** Shows or hides every board of mine, now and for boards added later. */
  setBoardsShown(input: { shown: boolean; displayName: string | null }): Promise<ProfileResult["status"]>;
  /** Shows my habit without a board to people who look me up. Says nothing about boards. */
  showAppHabit(input: { deviceId: string; displayName: string | null }): Promise<ProfileResult["status"]>;
  updateProfile(input: { handle?: string | null; displayName?: string | null }): Promise<ProfileResult>;

  fetchBoardVisibility(deviceIds: string[]): Promise<Record<string, { boardId: string | null; visibility: BoardVisibility }>>;
  setBoardVisibility(input: { deviceId: string; visibility: BoardVisibility }): Promise<{ visibility: BoardVisibility }>;
  removeAllBoardFollowers(deviceId: string): Promise<number>;
  /** "Play flashes on this board from people I follow" per device (devices.flash_for_following); null where the column isn't there. */
  fetchBoardFlash(deviceIds: string[]): Promise<Record<string, boolean | null>>;
  setBoardFlashForFollowers(input: { boardId: string; enabled: boolean }): Promise<boolean>;

  /** The whole person: every board, also those they add later. */
  follow(userId: string): Promise<FollowStatus>;
  /** Exactly these boards of theirs, at least one. */
  followBoards(input: { userId: string; boardIds: string[] }): Promise<FollowedBoards>;
  unfollow(ownerUserId: string): Promise<void>;
  removeFollower(followerUserId: string): Promise<void>;
  /** A community follow's flash settings (set_follow_flash). Share-code boards keep the old membership update. */
  setFollowFlash(input: FollowFlashPatch): Promise<boolean>;

  listFollowing(): Promise<FollowingEntry[]>;
  /** Community boards I follow, with my flash settings. Polled, not live. */
  listFollowingBoards(): Promise<FollowingBoard[]>;
  listFollowers(): Promise<FollowerEntry[]>;
  /** Boards of the people who follow me, hidden ones too. */
  listFollowerBoards(): Promise<CommunityBoard[]>;

  block(userId: string): Promise<void>;
  unblock(userId: string): Promise<void>;
  listBlocked(): Promise<BlockedPerson[]>;
  report(input: { userId: string; reason: ReportReason; note: string | null }): Promise<"ok" | "rate_limited">;

  listEveryone(cursor: EveryoneCursor | null): Promise<EveryonePage>;
  /** Shown boards by the name of their owner or their habit. */
  searchBoards(query: string): Promise<CommunityBoard[]>;
  getPerson(handle: string): Promise<CommunityPerson | null>;
}

export const EVERYONE_PAGE_SIZE = 30;
