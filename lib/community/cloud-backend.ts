// Runs the community RPC specs against Supabase. The shapes themselves are in
// lib/community/community-rpc.ts; this file only sends and checks errors.

import { runtimeConfig } from "@/lib/env";
import { getSupabaseClient } from "@/lib/supabase";

import type { CommunityBackend } from "./backend";
import { EVERYONE_PAGE_SIZE } from "./backend";
import {
  communityRpc,
  communitySwitch,
  configureCommunityAvatarOrigin,
  isCommunityMissingError,
  isPendingRpc,
  mapOwnBoardFlash,
  mapOwnBoardVisibility,
  OWN_BOARD_FLASH_SELECT,
  mapOwnProfile,
  OWN_BOARD_VISIBILITY_SELECT,
  OWN_PROFILE_COLUMNS,
  RpcSpec,
  UNAVAILABLE_COMMUNITY,
} from "./community-rpc";

configureCommunityAvatarOrigin(runtimeConfig.supabaseUrl || null);

function client() {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }
  return supabase;
}

export class CommunityRpcError extends Error {
  code: string | null;
  constructor(message: string, code: string | null) {
    super(message);
    this.name = "CommunityRpcError";
    this.code = code;
  }
}

type RpcCall = (
  name: string,
  args?: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;

// The C1 functions are not in the generated database types yet.
function rpcCall(...args: Parameters<RpcCall>) {
  const supabase = client();
  return (supabase.rpc as unknown as RpcCall).apply(supabase, args);
}

async function run<Input, Output>(rpcSpec: RpcSpec<Input, Output>, input: Input): Promise<Output> {
  const { data, error } = await rpcCall(rpcSpec.name, rpcSpec.args(input));
  if (error) {
    throw new CommunityRpcError(error.message, error.code ?? null);
  }
  return rpcSpec.map(data, input);
}

export const cloudCommunityBackend: CommunityBackend = {
  kind: "cloud",

  async fetchMe(userId) {
    // Every community door in the app waits for `available`, so this is the
    // app's one check of the server's switch.
    // The profile is asked for at the same time, and only looked at once the switch is on.
    const [answer, { data, error }] = await Promise.all([
      rpcCall(communitySwitch.name),
      client().from("profiles").select(OWN_PROFILE_COLUMNS).eq("user_id", userId).maybeSingle(),
    ]);
    if (answer.error && !isCommunityMissingError(answer.error)) {
      throw new CommunityRpcError(answer.error.message, answer.error.code ?? null);
    }
    if (!communitySwitch.isOn(answer)) {
      return UNAVAILABLE_COMMUNITY;
    }
    if (error) {
      if (isCommunityMissingError(error)) {
        return UNAVAILABLE_COMMUNITY;
      }
      throw new CommunityRpcError(error.message, error.code ?? null);
    }
    return mapOwnProfile(data);
  },
  fetchBoardChoice: () => run(communityRpc.getMyBoardChoice, undefined),
  async setBoardsShown(input) {
    return (await run(communityRpc.setMyBoardsShown, input)).status;
  },
  async showAppHabit(input) {
    return (await run(communityRpc.showAppHabit, input)).status;
  },
  updateProfile: (input) => run(communityRpc.updateCommunityProfile, input),

  async fetchBoardVisibility(deviceIds) {
    if (deviceIds.length === 0) return {};
    const { data, error } = await client()
      .from("devices")
      .select(OWN_BOARD_VISIBILITY_SELECT)
      .in("id", deviceIds);
    if (error) {
      throw new CommunityRpcError(error.message, error.code ?? null);
    }
    return mapOwnBoardVisibility(data);
  },
  setBoardVisibility: (input) => run(communityRpc.setBoardVisibility, input),
  async removeAllBoardFollowers(deviceId) {
    return (await run(communityRpc.removeAllBoardFollowers, { deviceId })).removed;
  },

  async fetchBoardFlash(deviceIds) {
    if (deviceIds.length === 0) return {};
    // The switch is offered only when the function that sets it is in use.
    if (isPendingRpc(communityRpc.setBoardFlashForFollowers.name)) {
      return Object.fromEntries(deviceIds.map((id) => [id, null]));
    }
    const { data, error } = await client().from("devices").select(OWN_BOARD_FLASH_SELECT).in("id", deviceIds);
    if (error) {
      // No column yet: the switch is not offered.
      if (isCommunityMissingError(error)) {
        return Object.fromEntries(deviceIds.map((id) => [id, null]));
      }
      throw new CommunityRpcError(error.message, error.code ?? null);
    }
    return mapOwnBoardFlash(data);
  },
  async setBoardFlashForFollowers(input) {
    return (await run(communityRpc.setBoardFlashForFollowers, input)).enabled;
  },

  async follow(userId) {
    return (await run(communityRpc.followPerson, { userId })).status;
  },
  async followBoards(input) {
    return run(communityRpc.followBoards, input);
  },
  async unfollow(ownerUserId) {
    await run(communityRpc.unfollowPerson, { ownerUserId });
  },
  async removeFollower(followerUserId) {
    await run(communityRpc.removeFollower, { followerUserId });
  },
  async setFollowFlash(input) {
    return (await run(communityRpc.setFollowFlash, input)).flashEnabled;
  },

  listFollowing: () => run(communityRpc.listFollowing, undefined),
  listFollowingBoards: () => run(communityRpc.listFollowingBoards, undefined),
  listFollowers: () => run(communityRpc.listMyFollowers, undefined),
  listFollowerBoards: () => run(communityRpc.listFollowerBoards, undefined),

  async block(userId) {
    await run(communityRpc.blockUser, { userId });
  },
  async unblock(userId) {
    await run(communityRpc.unblockUser, { userId });
  },
  listBlocked: () => run(communityRpc.listBlockedUsers, undefined),
  async report(input) {
    return (await run(communityRpc.reportUser, input)).status;
  },

  listEveryone: (cursor) => run(communityRpc.listCommunityBoards, { cursor, pageSize: EVERYONE_PAGE_SIZE }),
  searchBoards: (query) => run(communityRpc.searchCommunityBoards, { query }),
  getPerson: (handle) => run(communityRpc.getCommunityPerson, { handle }),
};
