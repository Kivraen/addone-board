import { useNavigation, usePreventRemove } from "expo-router/react-navigation";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Keyboard, useWindowDimensions, View } from "react-native";

import { Notice } from "@/components/community/community-ui";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { theme } from "@/constants/theme";
import { useCommunityActions, useCommunityMe } from "@/hooks/use-community";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { useSwipeBackLock } from "@/hooks/use-swipe-back-lock";
import { useWebUnsavedGuard } from "@/hooks/use-web-unsaved-guard";
import { plainProblem } from "@/lib/device-command-messages";
import { checkNames, classifyCommunityError, communityChangeFromProfile, handleChangeAvailableOn, NAME_PROBLEMS, profileStatusField, profileStatusMessage, shownNameNote } from "@/lib/community/rules";
import { showDialog } from "@/lib/dialog";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { isProfileMigrationRequiredError, isUsernameConflictError } from "@/lib/supabase/addone-repository";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { SocialProfile, SocialProfileUpdateInput } from "@/types/addone";

interface ProfileDraft {
  firstName: string;
  lastName: string;
  username: string;
}

interface ProfileDraftErrors {
  firstName?: string;
  lastName?: string;
  username?: string;
}

function buildDraft(profile: SocialProfile): ProfileDraft {
  return {
    firstName: profile.firstName ?? "",
    lastName: profile.lastName ?? "",
    username: profile.username ?? "",
  };
}

function validateDraft(draft: ProfileDraft): { errors: ProfileDraftErrors; payload?: SocialProfileUpdateInput } {
  const firstName = draft.firstName.trim();
  const lastName = draft.lastName.trim();
  const username = draft.username.trim().toLowerCase();
  const errors: ProfileDraftErrors = {};

  if (!firstName) {
    errors.firstName = "Required";
  }

  if (!lastName) {
    errors.lastName = "Required";
  }

  const names = checkNames(firstName, lastName);
  if (!names.ok && names.problem === "tooLong") {
    errors.lastName = NAME_PROBLEMS.tooLong;
  }

  if (!username) {
    errors.username = "Required";
  } else if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    errors.username = "Not allowed";
  }

  if (Object.keys(errors).length > 0) {
    return { errors };
  }

  return {
    errors,
    payload: {
      firstName,
      lastName,
      username,
    },
  };
}

/** First name, last name and username. The photo is changed on Profile. A page of its own, so Back leads to Profile and asks before edits are lost. */
export function EditProfileScreen() {
  const navigation = useNavigation();
  const router = useRouter();
  const isMountedRef = useIsMountedRef();
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { isLoading, isProfileKnown, isProfileOutOfReach, isSaving, profile, retryProfile, saveProfile } = useSocialProfile();
  const { me: communityMe } = useCommunityMe();
  const { updateProfile } = useCommunityActions();
  const [isRenaming, setIsRenaming] = useState(false);
  // null: nothing typed yet, so the account's own values show as soon as they are read.
  const [typed, setTyped] = useState<ProfileDraft | null>(null);
  const [fieldErrors, setFieldErrors] = useState<ProfileDraftErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isLeaving, setIsLeaving] = useState(false);
  /** What the page said about the change when Save was pressed. */
  const [heldNote, setHeldNote] = useState<string | null>(null);

  const saved = buildDraft(profile);
  const draft = typed ?? saved;
  const joined = Boolean(communityMe?.available && communityMe.joined);
  const communityChange = communityChangeFromProfile({ draft, joined, saved });
  // After the first change, a username in People can change once in 30 days.
  const usernameLockedUntil = joined ? handleChangeAvailableOn(communityMe?.handleChangedAt ?? null) : null;
  const hasUnsavedChanges =
    draft.firstName.trim() !== saved.firstName.trim() ||
    draft.lastName.trim() !== saved.lastName.trim() ||
    draft.username.trim().toLowerCase() !== saved.username.trim().toLowerCase();
  const isBusy = isSaving || isRenaming;
  // Once saved there is nothing left to say about the change: the shorter line would move the page while it leaves.
  const note = shownNameNote({ change: communityChange, shownName: communityMe?.displayName ?? null });
  const holdsPage = !isLeaving && (hasUnsavedChanges || isBusy);

  // After a reload in a browser there is no earlier page to go back to.
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : router.replace("/profile"));
  const latestGoBack = useRef(goBack);
  latestGoBack.current = goBack;

  usePreventRemove(holdsPage, ({ repeat }) => {
    Keyboard.dismiss();
    if (isBusy) return;
    showDialog("Discard changes?", "Your changes to your profile will be lost.", [
      { style: "cancel", text: "Stay" },
      {
        style: "destructive",
        text: "Discard",
        onPress: () => {
          setTyped(null);
          if (navigation.canGoBack()) {
            repeat();
          } else {
            setIsLeaving(true);
          }
        },
      },
    ]);
  });
  useSwipeBackLock(holdsPage);
  useWebUnsavedGuard(holdsPage, goBack);

  // Leaves once nothing holds the page back any more.
  useEffect(() => {
    if (isLeaving) latestGoBack.current();
  }, [isLeaving]);

  function changeField(patch: Partial<ProfileDraft>) {
    setHeldNote(null);
    setTyped((current) => ({ ...(current ?? saved), ...patch }));
    setFieldErrors((current) => ({ ...current, ...Object.fromEntries(Object.keys(patch).map((key) => [key, undefined])) }));
    setFormError(null);
  }

  async function handleSave() {
    const { errors, payload } = validateDraft(draft);
    setFieldErrors(errors);
    setFormError(null);
    Keyboard.dismiss();

    if (!payload) {
      triggerPrimaryActionFailureHaptic();
      return;
    }

    setHeldNote(note);
    // First what others see: a name or username that is refused then changes nothing.
    if (communityChange) {
      setIsRenaming(true);
      try {
        const { status } = await updateProfile.mutateAsync(communityChange);
        if (status !== "ok") {
          triggerPrimaryActionFailureHaptic();
          const text = profileStatusMessage(status) ?? "Try again.";
          const field = profileStatusField(status);
          if (!isMountedRef.current) return;
          if (field === "handle") setFieldErrors({ username: text });
          else if (field === "displayName") setFieldErrors({ lastName: text });
          else setFormError(text);
          return;
        }
      } catch (error) {
        triggerPrimaryActionFailureHaptic();
        if (isMountedRef.current) setFormError(classifyCommunityError(error).title);
        return;
      } finally {
        if (isMountedRef.current) setIsRenaming(false);
      }
    }

    try {
      await saveProfile(payload);

      triggerPrimaryActionSuccessHaptic();
      if (!isMountedRef.current) {
        return;
      }

      setIsLeaving(true);
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      if (!isMountedRef.current) {
        return;
      }

      setHeldNote(null);
      setFormError(
        isProfileMigrationRequiredError(error)
          ? "We couldn't save your profile right now. Please try again later."
          : isUsernameConflictError(error)
            ? "That username is already in use. Choose a different handle."
            : plainProblem(error, "We couldn't save your profile. Try again."),
      );
    }
  }

  // Empty fields would look like an account without a name, and saving them would replace the real one.
  // Saved and on its way out, the page stays as it is.
  if (!isProfileKnown && !isLeaving) {
    return (
      <ScreenScrollView
        bar={{ onBack: goBack, title: "Your name" }}
        contentContainerStyle={{ paddingTop: 8 }}
        contentMaxWidth={520}
        {...(wide ? WIDE_PAGE : null)}
      >
        {isProfileOutOfReach ? (
          <ScreenSection style={{ gap: 24 }}>
            <Notice text="Your profile couldn't be loaded." tone="error" />
            <Button label="Try again" onPress={() => void retryProfile()} />
          </ScreenSection>
        ) : null}
      </ScreenScrollView>
    );
  }

  return (
    <ScreenScrollView
      bar={{
        action: { busy: isSaving || isRenaming, disabled: !hasUnsavedChanges || isLoading || !isProfileKnown, label: "Save", onPress: () => void handleSave(), type: "step" },
        onBack: goBack,
        title: "Your name",
      }}
      contentContainerStyle={{ paddingTop: 8 }}
      contentMaxWidth={520}
      {...(wide ? WIDE_PAGE : null)}
    >
      <ScreenSection style={{ gap: 24, maxWidth: wide ? 560 : undefined }}>
          {formError ? <Notice text={formError} tone="error" /> : null}
          <View style={{ gap: 24 }}>
            <TextField
              autoCapitalize="words"
              autoCorrect={false}
              error={fieldErrors.firstName}
              label="First name"
              maxLength={40}
              onChangeText={(value) => changeField({ firstName: value })}
              textContentType="givenName"
              value={draft.firstName}
            />
            <TextField
              autoCapitalize="words"
              autoCorrect={false}
              error={fieldErrors.lastName}
              helper={heldNote ?? note}
              label="Last name"
              maxLength={40}
              onChangeText={(value) => changeField({ lastName: value })}
              textContentType="familyName"
              value={draft.lastName}
            />
            <TextField
              autoCapitalize="none"
              autoCorrect={false}
              editable={!usernameLockedUntil}
              error={fieldErrors.username}
              helper={
                usernameLockedUntil
                  ? `You can change it again on ${usernameLockedUntil.toLocaleDateString("en-US", { day: "numeric", month: "long" })}.`
                  : "3 to 20 lowercase letters, numbers or underscores."
              }
              label="Username"
              maxLength={20}
              onChangeText={(value) => changeField({ username: value.replace(/\s+/g, "").toLowerCase() })}
              prefix="@"
              style={usernameLockedUntil ? { color: theme.colors.textTertiary } : undefined}
              textContentType="username"
              value={draft.username}
            />
          </View>
      </ScreenSection>
    </ScreenScrollView>
  );
}
