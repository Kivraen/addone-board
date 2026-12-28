import { useNavigation, usePreventRemove } from "expo-router/react-navigation";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Keyboard, useWindowDimensions, View } from "react-native";

import { StudioAction, StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { Avatar, Notice } from "@/components/community/community-ui";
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
import { showDialog, showMenu } from "@/lib/dialog";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { canTakePhoto, prepareProfilePhoto } from "@/lib/profile-photo";
import { isProfileMigrationRequiredError, isUsernameConflictError } from "@/lib/supabase/addone-repository";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { SocialProfile, SocialProfilePhotoAsset, SocialProfileUpdateInput } from "@/types/addone";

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

/** First name, last name, username and photo. A page of its own, so Back leads to Profile and asks before edits are lost. */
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
  const [pendingAvatar, setPendingAvatar] = useState<SocialProfilePhotoAsset | null>(null);
  const [clearAvatar, setClearAvatar] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);

  const saved = buildDraft(profile);
  const draft = typed ?? saved;
  const joined = Boolean(communityMe?.available && communityMe.joined);
  const communityChange = communityChangeFromProfile({ draft, joined, saved });
  // After the first change, a username in People can change once in 30 days.
  const usernameLockedUntil = joined ? handleChangeAvailableOn(communityMe?.handleChangedAt ?? null) : null;
  const previewAvatarUri = pendingAvatar?.uri ?? (clearAvatar ? null : profile.avatarUrl);
  const previewName = `${draft.firstName.trim()} ${draft.lastName.trim()}`.trim() || "AddOne";
  const hasUnsavedChanges =
    draft.firstName.trim() !== saved.firstName.trim() ||
    draft.lastName.trim() !== saved.lastName.trim() ||
    draft.username.trim().toLowerCase() !== saved.username.trim().toLowerCase() ||
    Boolean(pendingAvatar) ||
    (clearAvatar && Boolean(profile.avatarUrl));
  const isBusy = isSaving || isRenaming;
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
          setPendingAvatar(null);
          setClearAvatar(false);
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

  async function applyPickedPhoto(asset: ImagePicker.ImagePickerAsset) {
    let photo: SocialProfilePhotoAsset;
    try {
      photo = await prepareProfilePhoto({ mimeType: asset.mimeType, uri: asset.uri });
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      if (isMountedRef.current) {
        setFormError(plainProblem(error, "We couldn't open that picture. Try another one."));
      }
      return;
    }

    if (isMountedRef.current) {
      setPendingAvatar(photo);
      setClearAvatar(false);
      setFormError(null);
    }
  }

  async function chooseFromLibrary() {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!isMountedRef.current) {
      return;
    }

    if (!permission.granted) {
      triggerPrimaryActionFailureHaptic();
      setFormError("Allow photo access to choose a profile picture.");
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      allowsEditing: true,
      aspect: [1, 1],
      mediaTypes: ["images"],
      quality: 0.85,
    });

    if (!isMountedRef.current || result.canceled || !result.assets[0]) {
      return;
    }

    await applyPickedPhoto(result.assets[0]);
  }

  async function takePhoto() {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!isMountedRef.current) {
      return;
    }

    if (!permission.granted) {
      triggerPrimaryActionFailureHaptic();
      setFormError("Allow camera access to take a profile picture.");
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      allowsEditing: true,
      aspect: [1, 1],
      cameraType: ImagePicker.CameraType.front,
      mediaTypes: ["images"],
      quality: 0.85,
    });

    if (!isMountedRef.current || result.canceled || !result.assets[0]) {
      return;
    }

    await applyPickedPhoto(result.assets[0]);
  }

  function changeField(patch: Partial<ProfileDraft>) {
    setTyped((current) => ({ ...(current ?? saved), ...patch }));
    setFieldErrors((current) => ({ ...current, ...Object.fromEntries(Object.keys(patch).map((key) => [key, undefined])) }));
    setFormError(null);
  }

  function openPhotoActions() {
    triggerNavigationHaptic();
    showMenu("Profile photo", [
      { label: "Choose a photo", onPress: () => void chooseFromLibrary() },
      ...(canTakePhoto() ? [{ label: "Take a photo", onPress: () => void takePhoto() }] : []),
      ...(previewAvatarUri
        ? [
            {
              destructive: true,
              label: "Remove photo",
              onPress: () => {
                setPendingAvatar(null);
                setClearAvatar(true);
                setFormError(null);
              },
            },
          ]
        : []),
    ]);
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
      await saveProfile({
        ...payload,
        avatarAsset: pendingAvatar,
        clearAvatar,
      });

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
  if (!isProfileKnown) {
    return (
      <ScreenScrollView
        contentContainerStyle={{ paddingTop: 8 }}
        contentMaxWidth={520}
        {...(wide ? WIDE_PAGE : null)}
        header={<StudioHeader left={<StudioBack onPress={goBack} />} title="Edit profile" />}
      >
        {isProfileOutOfReach ? (
          <ScreenSection style={{ gap: 20, paddingTop: 8 }}>
            <Notice text="Your profile couldn't be loaded." tone="error" />
            <Button label="Try again" onPress={() => void retryProfile()} />
          </ScreenSection>
        ) : null}
      </ScreenScrollView>
    );
  }

  return (
    <ScreenScrollView
      contentContainerStyle={{ paddingTop: 8 }}
      contentMaxWidth={520}
      {...(wide ? WIDE_PAGE : null)}
      header={
        <StudioHeader
          action={<StudioAction busy={isSaving || isRenaming} disabled={!hasUnsavedChanges || isLoading || !isProfileKnown} label="Save" onPress={() => void handleSave()} />}
          left={<StudioBack onPress={goBack} />}
          title="Edit profile"
        />
      }
    >
      <ScreenSection style={wide ? { flexDirection: "row", alignItems: "flex-start", gap: 72, paddingTop: 20 } : { gap: 28, paddingTop: 8 }}>
        <View style={wide ? { width: 320, alignItems: "flex-start", gap: 20 } : { alignItems: "center", gap: 14 }}>
          <Avatar name={previewName} size={wide ? 128 : 104} url={previewAvatarUri} />
          <Button compact label={previewAvatarUri ? "Change photo" : "Add a photo"} onPress={openPhotoActions} tone="secondary" />
        </View>
        <View style={wide ? { flex: 1, maxWidth: 560, gap: 28 } : { gap: 28 }}>
          {formError ? <Notice text={formError} tone="error" /> : null}
          <View style={{ gap: 22 }}>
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
              helper={shownNameNote({ change: communityChange, shownName: communityMe?.displayName ?? null })}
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
        </View>
      </ScreenSection>
    </ScreenScrollView>
  );
}
