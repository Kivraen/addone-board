import AsyncStorage from "@react-native-async-storage/async-storage";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import {
  fetchProfile,
  isUsernameConflictError,
  removeProfileAvatar,
  saveProfile as saveCloudProfile,
  saveProfileNames,
  uploadProfileAvatar,
  UsernameConflictError,
} from "@/lib/supabase/addone-repository";
import { SocialProfile, SocialProfileUpdateInput } from "@/types/addone";

const DEMO_PROFILE_USER_ID = "demo-user";
const DEMO_RESERVED_USERNAMES = new Set(["addone", "friend", "friends", "taken"]);
const SOCIAL_PROFILE_COMPLETED_KEY_PREFIX = "addone:social-profile-completed";

// Seeded demo profile aligned with the metadata-pack screenshot identity
// (Ava Moreno / @avamoreno). Without a complete profile, the Friends tab
// renders its "Finish your profile first" gate even in reviewer-preview
// mode, which meant App Review + anyone opening the demo saw an empty
// Friends gate instead of the three seeded friend boards.
let demoProfileState: SocialProfile = {
  avatarUrl: null,
  displayName: "Ava Moreno",
  firstName: "Ava",
  lastName: "Moreno",
  updatedAt: new Date().toISOString(),
  userId: DEMO_PROFILE_USER_ID,
  username: "avamoreno",
};

function delay(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function normalizeOptionalText(value?: string | null) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function normalizeUsername(value?: string | null) {
  const normalized = value?.trim().toLowerCase();
  return normalized ? normalized : null;
}

function buildFallbackProfile(params: { userId: string }): SocialProfile {
  return {
    avatarUrl: null,
    displayName: "AddOne User",
    firstName: null,
    lastName: null,
    updatedAt: null,
    userId: params.userId,
    username: null,
  };
}

function completedProfileStorageKey(userId: string) {
  return `${SOCIAL_PROFILE_COMPLETED_KEY_PREFIX}:${userId}`;
}

async function persistCompletedSocialProfile(userId: string) {
  await AsyncStorage.setItem(completedProfileStorageKey(userId), "true");
}

function mapProfileToSocialProfile(
  profile: Awaited<ReturnType<typeof fetchProfile>>,
  fallback: SocialProfile,
): SocialProfile {
  if (!profile) {
    return fallback;
  }

  return {
    avatarUrl: profile.avatar_url,
    displayName: profile.display_name,
    firstName: profile.first_name,
    lastName: profile.last_name,
    updatedAt: profile.updated_at,
    userId: profile.user_id,
    username: profile.username,
  };
}

async function fetchDemoProfile() {
  await delay(120);
  return { ...demoProfileState };
}

async function saveDemoProfile(input: SocialProfileUpdateInput) {
  await delay(180);

  const nextUsername = normalizeUsername(input.username);
  const firstName = normalizeOptionalText(input.firstName);
  const lastName = normalizeOptionalText(input.lastName);
  if (!nextUsername) {
    throw new Error("Username is required.");
  }
  if (!firstName || !lastName) {
    throw new Error("First and last name are required.");
  }

  if (DEMO_RESERVED_USERNAMES.has(nextUsername) && nextUsername !== demoProfileState.username) {
    throw new UsernameConflictError();
  }

  demoProfileState = {
    avatarUrl: input.clearAvatar ? null : input.avatarAsset?.uri ?? demoProfileState.avatarUrl,
    displayName: `${firstName} ${lastName}`,
    firstName,
    lastName,
    updatedAt: new Date().toISOString(),
    userId: DEMO_PROFILE_USER_ID,
    username: nextUsername,
  };

  return { ...demoProfileState };
}

export function hasCompletedSocialProfile(
  profile: Pick<SocialProfile, "displayName" | "firstName" | "lastName" | "username"> | null | undefined,
) {
  return Boolean(
    profile?.displayName.trim() &&
      profile?.firstName?.trim() &&
      profile?.lastName?.trim() &&
      profile?.username?.trim(),
  );
}

export function useSocialProfile() {
  const { isAuthenticated, mode, status, user } = useAuth();
  const queryClient = useQueryClient();
  const resolvedUserId = mode === "demo" ? DEMO_PROFILE_USER_ID : user?.id ?? null;
  const [completedMemoryLoaded, setCompletedMemoryLoaded] = useState(false);
  const [hasCompletedProfileOnce, setHasCompletedProfileOnce] = useState(false);
  const fallbackProfile = buildFallbackProfile({
    userId: resolvedUserId ?? DEMO_PROFILE_USER_ID,
  });

  const profileQuery = useQuery({
    enabled: isAuthenticated && !!resolvedUserId && (mode === "demo" || status === "signedIn"),
    queryFn: async () => {
      if (mode === "demo") {
        return fetchDemoProfile();
      }

      return mapProfileToSocialProfile(await fetchProfile(user!.id), fallbackProfile);
    },
    queryKey: addOneQueryKeys.profile(resolvedUserId),
  });

  const saveMutation = useMutation({
    mutationFn: async (input: SocialProfileUpdateInput) => {
      if (!resolvedUserId) {
        throw new Error("You need to sign in before editing your profile.");
      }

      if (mode === "demo") {
        return saveDemoProfile(input);
      }

      const firstName = input.firstName.trim();
      const lastName = input.lastName.trim();
      const saved = profileQuery.data;
      // A new photo or username alone does not rename anyone.
      const keepsNames = Boolean(saved && saved.displayName !== fallbackProfile.displayName && saved.firstName === firstName && saved.lastName === lastName);
      let avatarUrl = profileQuery.data?.avatarUrl ?? fallbackProfile.avatarUrl;

      if (input.clearAvatar) {
        await removeProfileAvatar(resolvedUserId);
        avatarUrl = null;
      } else if (input.avatarAsset) {
        avatarUrl = await uploadProfileAvatar({
          mimeType: input.avatarAsset.mimeType,
          uri: input.avatarAsset.uri,
          userId: resolvedUserId,
        });
      }

      return mapProfileToSocialProfile(
        await saveCloudProfile({
          profile: {
            avatarUrl,
            displayName: keepsNames ? saved!.displayName : undefined,
            firstName,
            lastName,
            username: input.username,
          },
          userId: resolvedUserId,
        }),
        fallbackProfile,
      );
    },
    onSuccess: async (nextProfile) => {
      // An answer from before the save, still on its way, would bring the old names back.
      await queryClient.cancelQueries({ queryKey: addOneQueryKeys.profile(resolvedUserId) });
      queryClient.setQueryData(addOneQueryKeys.profile(resolvedUserId), nextProfile);

      if (resolvedUserId && hasCompletedSocialProfile(nextProfile)) {
        setHasCompletedProfileOnce(true);
        await persistCompletedSocialProfile(resolvedUserId).catch(() => undefined);
      }

      if (mode === "cloud" && user?.id) {
        await queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(user.id) });
      }
    },
  });

  // The two names alone: the photo, the username and the shown name stay as they are.
  const saveNamesMutation = useMutation({
    mutationFn: async (input: { firstName: string; lastName: string }) => {
      if (!resolvedUserId) throw new Error("You need to sign in before editing your profile.");
      if (mode === "demo") demoProfileState = { ...demoProfileState, ...input };
      else await saveProfileNames({ ...input, userId: resolvedUserId });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: addOneQueryKeys.profile(resolvedUserId) }),
  });

  useEffect(() => {
    let cancelled = false;

    setHasCompletedProfileOnce(false);
    setCompletedMemoryLoaded(false);

    if (!resolvedUserId) {
      setCompletedMemoryLoaded(true);
      return;
    }

    void AsyncStorage.getItem(completedProfileStorageKey(resolvedUserId))
      .then((value) => {
        if (cancelled) {
          return;
        }

        setHasCompletedProfileOnce(value === "true");
      })
      .catch(() => {
        // Local completion memory is a UX guard only. If it is unavailable,
        // fall back to the server profile query instead of blocking profile edit.
      })
      .finally(() => {
        if (!cancelled) {
          setCompletedMemoryLoaded(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedUserId]);

  const queryProfileIsComplete = hasCompletedSocialProfile(profileQuery.data ?? null);
  const isComplete = queryProfileIsComplete || hasCompletedProfileOnce;

  useEffect(() => {
    if (!resolvedUserId || !queryProfileIsComplete || hasCompletedProfileOnce) {
      return;
    }

    setHasCompletedProfileOnce(true);
    void persistCompletedSocialProfile(resolvedUserId).catch(() => undefined);
  }, [hasCompletedProfileOnce, queryProfileIsComplete, resolvedUserId]);

  const isLoadingCompletionMemory = Boolean(resolvedUserId) && !completedMemoryLoaded && !queryProfileIsComplete;

  return {
    hasCompletedProfileOnce,
    isComplete,
    isLoading: profileQuery.isLoading || isLoadingCompletionMemory,
    isSaving: saveMutation.isPending,
    profile: profileQuery.data ?? fallbackProfile,
    /** False while `profile` is only a stand-in: its name must not be shown as the person's own. */
    isProfileKnown: profileQuery.data !== undefined,
    profileError: profileQuery.error,
    isFetchingProfile: profileQuery.isFetching,
    retryProfile: profileQuery.refetch,
    saveError: saveMutation.error,
    saveNames: saveNamesMutation.mutateAsync,
    saveProfile: saveMutation.mutateAsync,
    usernameConflict: isUsernameConflictError(saveMutation.error),
  };
}
