import { useIsFocused } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import {StudioAction, StudioBack, StudioHeader, StudioTitle} from "@/components/app/studio-controls";

import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { ComponentProps, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Keyboard,
  Pressable,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";

import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCommunityMe } from "@/hooks/use-community";
import { legacyProfileEditor } from "@/lib/community/rules";
import { useDevices } from "@/hooks/use-devices";
import { useStartBoardSetup } from "@/hooks/use-start-board-setup";
import { showsProfileAddBoard } from "@/lib/owned-boards";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { useSocialProfile } from "@/hooks/use-social-profile";
import {
  triggerNavigationHaptic,
  triggerPrimaryActionFailureHaptic,
  triggerPrimaryActionSuccessHaptic,
} from "@/lib/haptics";
import { withAlpha } from "@/lib/color";
import {
  isProfileMigrationRequiredError,
  isUsernameConflictError,
} from "@/lib/supabase/addone-repository";
import { canTakePhoto, prepareProfilePhoto } from "@/lib/profile-photo";
import { SocialProfile, SocialProfilePhotoAsset, SocialProfileUpdateInput } from "@/types/addone";

interface ProfileTabContentProps {
  bottomInset?: number;
}

const FRIENDS_EDIT_EXIT_CLEANUP_DELAY_MS = 420;
const consumedFriendsEditRequestKeys = new Set<string>();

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

type FriendsEditExitPhase = "idle" | "exiting" | "ready-to-reset";

function normalizeRouteParam(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

function buildFriendsEditRequestKey(editToken: string | null) {
  return editToken ?? "legacy-friends-edit";
}

function buildDraft(profile: SocialProfile): ProfileDraft {
  return {
    firstName: profile.firstName ?? "",
    lastName: profile.lastName ?? "",
    username: profile.username ?? "",
  };
}

function makeProfileSignature(profile: SocialProfile) {
  return [
    profile.userId,
    profile.updatedAt ?? "pending",
    profile.displayName,
    profile.username ?? "",
    profile.firstName ?? "",
    profile.lastName ?? "",
    profile.avatarUrl ?? "",
  ].join(":");
}

function buildInitials(firstName: string, lastName: string, fallback: string) {
  const candidate = `${firstName} ${lastName}`.trim() || fallback;

  const letters = candidate
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return letters || "A";
}

function validateDraft(draft: ProfileDraft): { errors: ProfileDraftErrors; payload?: SocialProfileUpdateInput } {
  const firstName = draft.firstName.trim();
  const lastName = draft.lastName.trim();
  const username = draft.username.trim().toLowerCase();
  const errors: ProfileDraftErrors = {};

  if (!firstName) {
    errors.firstName = "First name is required.";
  }

  if (!lastName) {
    errors.lastName = "Last name is required.";
  }

  if (!username) {
    errors.username = "Username is required.";
  } else if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    errors.username = "Use 3-20 lowercase letters, numbers, or underscores.";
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

function FieldLabel({ children }: { children: string }) {
  return (
    <Text
      style={{
        color: theme.colors.textPrimary,
        fontFamily: theme.typography.label.fontFamily,
        fontSize: theme.typography.label.fontSize,
        lineHeight: theme.typography.label.lineHeight,
      }}
    >
      {children}
    </Text>
  );
}

function formatFieldStatus(error?: string) {
  if (!error) {
    return null;
  }

  if (/required/i.test(error)) {
    return "Required";
  }

  if (/3-20 lowercase letters, numbers, or underscores/i.test(error)) {
    return "Not allowed";
  }

  return error;
}

function FieldHeader({ error, label }: { error?: string; label: string }) {
  const status = formatFieldStatus(error);

  return (
    <View
      style={{
        alignItems: "center",
        flexDirection: "row",
        justifyContent: "space-between",
        gap: 12,
        minHeight: theme.typography.label.lineHeight,
      }}
    >
      <FieldLabel>{label}</FieldLabel>
      {status ? (
        <Text
          numberOfLines={1}
          style={{
            color: theme.colors.statusErrorMuted,
            flexShrink: 1,
            fontFamily: theme.typography.body.fontFamily,
            fontSize: 12,
            lineHeight: 16,
            textAlign: "right",
          }}
        >
          {status}
        </Text>
      ) : null}
    </View>
  );
}

function HelperCopy({ children, tone = "default" }: { children: ReactNode; tone?: "default" | "error" | "success" }) {
  return (
    <Text
      selectable
      style={{
        color:
          tone === "error"
            ? theme.colors.statusErrorMuted
            : tone === "success"
              ? theme.colors.accentAmber
              : theme.colors.textSecondary,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: 14,
        lineHeight: 20,
      }}
    >
      {children}
    </Text>
  );
}

function ProfilePageHeader(props: {
  helperText?: string | null;
  isEditing: boolean;
  onCancel: () => void;
  onSave: () => void;
  saveDisabled: boolean;
  saveLoading: boolean;
}) {
  return <View style={{gap:8}}>
    {props.isEditing?<StudioHeader title="Edit profile" left={<StudioBack onPress={props.onCancel} label="Cancel editing"/>}
      action={<StudioAction label="Save" disabled={props.saveDisabled} busy={props.saveLoading} onPress={props.onSave}/>}/>:<StudioTitle title="Profile"/>}
    {props.helperText?<HelperCopy>{props.helperText}</HelperCopy>:null}
  </View>
}

function LegalEntryRow(props: {
  destructive?: boolean;
  href?: ComponentProps<typeof Link>["href"];
  icon: keyof typeof Ionicons.glyphMap;
  onPress?: () => void;
  title: string;
}) {
  const row = (
      <Pressable
        accessibilityRole="button"
        onPress={props.onPress}
        onPressIn={triggerNavigationHaptic}
        style={{
          alignItems: "center",
          flexDirection: "row",
          gap: 12,
          borderRadius: theme.radius.sheet,
          paddingHorizontal: 4,
          paddingVertical: 13,
        }}
      >
        <View
          style={{
            alignItems: "center",
            justifyContent: "center",
            width: 32,
            height: 32, borderRadius:10,backgroundColor:props.destructive?"#FF958913":"#A5F6CE0F",
          }}
        >
          <Ionicons
            color={props.destructive ? theme.colors.statusErrorMuted : theme.colors.accentSuccess}
            name={props.icon}
            size={18}
          />
        </View>
        <Text
          selectable
          style={{
            color: props.destructive ? theme.colors.statusErrorMuted : theme.colors.textPrimary,
            flex: 1,
            fontFamily: theme.typography.label.fontFamily,
            fontSize: 16, fontWeight:"500",
          }}
        >
          {props.title}
        </Text>
        <Ionicons
          color={props.destructive ? theme.colors.statusErrorMuted : theme.colors.textTertiary}
          name="chevron-forward"
          size={16}
        />
      </Pressable>
  );
  return props.href ? (
    <Link href={props.href} asChild>
      {row}
    </Link>
  ) : (
    row
  );
}

function InlineFeedback({ message }: { message: string }) {
  return (
    <View
      style={{
        borderRadius: theme.radius.sheet,
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.statusErrorMuted, 0.18),
        backgroundColor: withAlpha(theme.colors.statusErrorMuted, 0.08),
        paddingHorizontal: 14,
        paddingVertical: 12,
      }}
    >
      <HelperCopy tone="error">{message}</HelperCopy>
    </View>
  );
}

function FormField(props: {
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  autoCorrect?: boolean;
  error?: string;
  label: string;
  maxLength?: number;
  onChangeText: (value: string) => void;
  placeholder: string;
  textContentType?: "familyName" | "givenName" | "name" | "nickname" | "username";
  value: string;
}) {
  return (
    <View style={{ gap: 8 }}>
      <FieldHeader error={props.error} label={props.label} />
      <TextInput
        autoCapitalize={props.autoCapitalize ?? "words"}
        autoCorrect={props.autoCorrect ?? false}
        maxLength={props.maxLength}
        onChangeText={props.onChangeText}
        placeholder={props.placeholder}
        placeholderTextColor={theme.colors.textMuted}
        style={{
          borderRadius: 12,
          borderWidth: 1,
          borderColor: props.error
            ? withAlpha(theme.colors.statusErrorMuted, 0.28)
            : withAlpha(theme.colors.textPrimary, 0.08),
          backgroundColor: withAlpha(theme.colors.bgBase, 0.72),
          color: theme.colors.textPrimary,
          fontFamily: theme.typography.body.fontFamily,
          fontSize: theme.typography.body.fontSize,
          fontWeight: "400",
          letterSpacing: 0,
          paddingHorizontal: 16,
          paddingVertical: 14,
        }}
        textContentType={props.textContentType}
        value={props.value}
      />
    </View>
  );
}

function PhotoActionPill(props: {
  destructive?: boolean;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: 8,
        borderRadius: theme.radius.full,
        borderWidth: 1,
        borderColor: props.destructive
          ? withAlpha(theme.colors.statusErrorMuted, 0.24)
          : withAlpha(theme.colors.textPrimary, 0.08),
        backgroundColor: props.destructive
          ? withAlpha(theme.colors.statusErrorMuted, 0.1)
          : withAlpha(theme.colors.bgElevated, 0.76),
        paddingHorizontal: 12,
        paddingVertical: 9,
      }}
    >
      <Ionicons
        color={props.destructive ? theme.colors.statusErrorMuted : theme.colors.textSecondary}
        name={props.icon}
        size={16}
      />
      <Text
        style={{
          color: props.destructive ? theme.colors.statusErrorMuted : theme.colors.textPrimary,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: theme.typography.label.fontSize,
          lineHeight: theme.typography.label.lineHeight,
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function AccountOverflowButton(props: {
  icon?: keyof typeof Ionicons.glyphMap;
  isOpen?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.icon==="log-out-outline"?"Sign out":props.icon==="eye-off-outline"?"Exit sample preview":"Account options"}
      hitSlop={4}
      onPress={props.onPress}
      style={{
        alignItems: "center",
        justifyContent: "center",
        width: 36,
        height: 36,
        borderRadius: theme.radius.full,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.textPrimary, 0.08),
        backgroundColor: withAlpha(theme.colors.bgElevated, 0.72),
        boxShadow: `0px 10px 24px ${withAlpha(theme.colors.bgBase, 0.14)}`,
      }}
    >
      <Ionicons
        color={theme.colors.textSecondary}
        name={props.icon ?? (props.isOpen ? "close" : "ellipsis-horizontal")}
        size={18}
      />
    </Pressable>
  );
}

function ProfileEditActionButton({ attention = false, onPress }: { attention?: boolean; onPress: () => void }) {
  const borderColor = attention ? withAlpha(theme.colors.accentAmber, 0.38) : withAlpha(theme.colors.textPrimary, 0.08);
  const backgroundColor = attention ? withAlpha(theme.colors.accentAmber, 0.13) : withAlpha(theme.colors.bgElevated, 0.72);
  const iconColor = attention ? theme.colors.accentAmber : theme.colors.textSecondary;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Edit profile"
      accessibilityHint={attention ? "Finish your profile setup" : undefined}
      hitSlop={4}
      onPress={onPress}
      style={{
        alignItems: "center",
        justifyContent: "center",
        width: 36,
        height: 36,
        borderRadius: theme.radius.full,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor,
        backgroundColor,
        boxShadow: `0px 10px 24px ${withAlpha(theme.colors.bgBase, 0.14)}`,
      }}
    >
      <Ionicons color={iconColor} name="pencil-outline" size={17} />
    </Pressable>
  );
}

function AccountMenuAction(props: {
  destructive?: boolean;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  accessibilityHint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.accessibilityHint}
      onPress={props.onPress}
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: 10,
        minHeight: 44,
        borderRadius: 14,
        borderCurve: "continuous",
        backgroundColor: props.destructive
          ? withAlpha(theme.colors.statusErrorMuted, 0.1)
          : withAlpha(theme.colors.textPrimary, 0.04),
        paddingHorizontal: 12,
      }}
    >
      <Ionicons
        color={props.destructive ? theme.colors.statusErrorMuted : theme.colors.textSecondary}
        name={props.icon}
        size={16}
      />
      <Text
        style={{
          color: props.destructive ? theme.colors.statusErrorMuted : theme.colors.textPrimary,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: 15,
          lineHeight: 18,
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function AvatarPreview(props: {
  fallbackDisplayName: string;
  firstName: string;
  lastName: string;
  size?: number;
  uri: string | null;
}) {
  const initials = buildInitials(props.firstName, props.lastName, props.fallbackDisplayName);
  const size = props.size ?? 86;
  const radius = Math.round(size * 0.28);

  return (
    <View
      style={{
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: radius,
        overflow: "hidden",
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.textPrimary, 0.08),
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
      }}
    >
      {props.uri ? (
        <Image contentFit="cover" source={props.uri} style={{ width: "100%", height: "100%" }} />
      ) : (
        <Text
          style={{
            color: theme.colors.textPrimary,
            fontFamily: theme.typography.title.fontFamily,
            fontSize: theme.typography.title.fontSize,
            lineHeight: theme.typography.title.lineHeight,
          }}
        >
          {initials}
        </Text>
      )}
    </View>
  );
}

export function ProfileTabContent({ bottomInset = theme.layout.tabScrollBottom }: ProfileTabContentProps) {
  const params = useLocalSearchParams<{ edit?: string | string[]; editToken?: string | string[]; from?: string | string[] }>();
  const router = useRouter();
  const isMountedRef = useIsMountedRef();
  const isFocused = useIsFocused();
  const { width } = useWindowDimensions();
  const { exitReviewerPreview, isReviewerPreview, mode, signOut, userEmail } = useAuth();
  const { isComplete, isLoading, isSaving, profile, saveProfile } = useSocialProfile();
  const { devices, unfinishedSetup } = useDevices();
  const { me: communityMe } = useCommunityMe();
  const startBoardSetup = useStartBoardSetup();
  const fromFriends = normalizeRouteParam(params.from) === "friends";
  const requestedEditMode = normalizeRouteParam(params.edit) === "1";
  const requestedEditToken = normalizeRouteParam(params.editToken);
  const friendsEditRequestKey = fromFriends && requestedEditMode ? buildFriendsEditRequestKey(requestedEditToken) : null;
  const shouldOpenRequestedEditMode =
    requestedEditMode && (!friendsEditRequestKey || !consumedFriendsEditRequestKeys.has(friendsEditRequestKey));
  const isNarrow = width < 430;

  const [draft, setDraft] = useState<ProfileDraft>(() => buildDraft(profile));
  const [fieldErrors, setFieldErrors] = useState<ProfileDraftErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingAvatar, setPendingAvatar] = useState<SocialProfilePhotoAsset | null>(null);
  const [clearAvatar, setClearAvatar] = useState(false);
  const [isEditing, setIsEditing] = useState(shouldOpenRequestedEditMode);
  const [friendsEditExitPhase, setFriendsEditExitPhase] = useState<FriendsEditExitPhase>("idle");
  const [isPhotoMenuVisible, setIsPhotoMenuVisible] = useState(false);
  const [isAccountMenuVisible, setIsAccountMenuVisible] = useState(false);
  const returnToFriendsAfterEditRef = useRef(fromFriends && shouldOpenRequestedEditMode);
  const shouldResetFriendsEditDraftRef = useRef(false);
  const renderIsEditing =
    (isEditing || shouldOpenRequestedEditMode) &&
    (shouldOpenRequestedEditMode || friendsEditExitPhase !== "ready-to-reset" || !isFocused);

  const profileSignature = makeProfileSignature(profile);

  useEffect(() => {
    setDraft(buildDraft(profile));
    setFieldErrors({});
    setFormError(null);
    setPendingAvatar(null);
    setClearAvatar(false);
    setIsPhotoMenuVisible(false);
    setIsAccountMenuVisible(false);
  }, [profileSignature]);

  useEffect(() => {
    if (shouldOpenRequestedEditMode) {
      setFriendsEditExitPhase("idle");
      returnToFriendsAfterEditRef.current = fromFriends;
      setIsEditing(true);
    }
  }, [fromFriends, requestedEditToken, shouldOpenRequestedEditMode]);

  // A joined person's public name and handle belong to the community: shown
  // here read only, never sent from this editor (first and last name stay private).
  const editor = legacyProfileEditor({
    joined: Boolean(communityMe?.available && communityMe.joined),
    communityHandle: communityMe?.handle ?? null,
    communityDisplayName: communityMe?.displayName ?? null,
    draftUsername: draft.username,
  });
  const communityIdentity = editor.mode === "community" ? editor : null;
  const previewUsername = useMemo(
    () =>
      communityIdentity
        ? communityIdentity.handle
        : renderIsEditing
          ? draft.username.trim().toLowerCase()
          : profile.username ?? "",
    [communityIdentity, draft.username, profile.username, renderIsEditing],
  );
  const previewAvatarUri = renderIsEditing ? pendingAvatar?.uri ?? (clearAvatar ? null : profile.avatarUrl) : profile.avatarUrl;
  const profileNeedsSetup = !isLoading && !isComplete;
  const gateMode = returnToFriendsAfterEditRef.current && !isComplete && renderIsEditing;
  const introCopy = gateMode ? "Add your name and username before People opens." : null;
  const previewName = useMemo(() => {
    if (communityIdentity) {
      return communityIdentity.displayName;
    }
    const value = renderIsEditing
      ? `${draft.firstName.trim()} ${draft.lastName.trim()}`.trim()
      : profile.displayName.trim();
    if (value) {
      return value;
    }

    return isComplete ? profile.displayName : "Your name";
  }, [communityIdentity, draft.firstName, draft.lastName, isComplete, profile.displayName, renderIsEditing]);
  const avatarFallbackDisplayName = isComplete ? profile.displayName : "AddOne";
  const previewEmail = mode === "cloud" ? userEmail?.trim() || "you@example.com" : "you@example.com";
  const isPreviewNamePlaceholder = previewName === "Your name";
  const isPreviewUsernamePlaceholder = !previewUsername;
  const isPreviewEmailPlaceholder = !userEmail?.trim();
  const baselineDraft = useMemo(() => buildDraft(profile), [profileSignature]);
  const hasDraftChanges = useMemo(() => {
    return (
      draft.firstName.trim() !== baselineDraft.firstName.trim() ||
      draft.lastName.trim() !== baselineDraft.lastName.trim() ||
      draft.username.trim().toLowerCase() !== baselineDraft.username.trim().toLowerCase()
    );
  }, [baselineDraft.firstName, baselineDraft.lastName, baselineDraft.username, draft.firstName, draft.lastName, draft.username]);
  const hasAvatarChanges = Boolean(pendingAvatar) || (clearAvatar && Boolean(profile.avatarUrl));
  const hasUnsavedChanges = hasDraftChanges || hasAvatarChanges;
  const accountActionCount = (isReviewerPreview ? 1 : 0) + (mode === "cloud" ? 1 : 0);
  const singleAccountAction =
    accountActionCount === 1 ? (mode === "cloud" ? "sign-out" : isReviewerPreview ? "exit-preview" : null) : null;
  const canOpenAccountMenu = isReviewerPreview || mode === "cloud";
  const showEditAction = !renderIsEditing && !isLoading;
  const profileActionPaddingRight = showEditAction || canOpenAccountMenu ? 48 : 0;

  const resetDraftState = useCallback(() => {
    setDraft(buildDraft(profile));
    setFieldErrors({});
    setFormError(null);
    setPendingAvatar(null);
    setClearAvatar(false);
    setIsPhotoMenuVisible(false);
  }, [profile]);

  const finishFriendsEditCleanup = useCallback(() => {
    returnToFriendsAfterEditRef.current = false;
    setIsAccountMenuVisible(false);
    setIsPhotoMenuVisible(false);
    if (shouldResetFriendsEditDraftRef.current) {
      shouldResetFriendsEditDraftRef.current = false;
      resetDraftState();
    }
    setIsEditing(false);
    setFriendsEditExitPhase("idle");
  }, [resetDraftState]);

  useEffect(() => {
    if (friendsEditExitPhase === "exiting" && !isFocused) {
      setFriendsEditExitPhase("ready-to-reset");
      return;
    }

    if (!isFocused || friendsEditExitPhase !== "ready-to-reset") {
      return;
    }

    if (isFocused) {
      finishFriendsEditCleanup();
      return;
    }

    const timeoutId = setTimeout(finishFriendsEditCleanup, FRIENDS_EDIT_EXIT_CLEANUP_DELAY_MS);
    return () => clearTimeout(timeoutId);
  }, [finishFriendsEditCleanup, friendsEditExitPhase, isFocused]);

  function returnToFriends(options?: { resetDraft?: boolean }) {
    Keyboard.dismiss();
    const shouldResetDraft = options?.resetDraft ?? false;
    if (friendsEditRequestKey) {
      consumedFriendsEditRequestKeys.add(friendsEditRequestKey);
    }
    shouldResetFriendsEditDraftRef.current = shouldResetDraft;
    setFriendsEditExitPhase("exiting");
    router.navigate("/friends");
  }

  function openEditMode() {
    triggerNavigationHaptic();
    setIsAccountMenuVisible(false);
    resetDraftState();
    returnToFriendsAfterEditRef.current = false;
    setIsEditing(true);
  }

  function cancelEditMode() {
    Keyboard.dismiss();

    if (returnToFriendsAfterEditRef.current) {
      returnToFriends({ resetDraft: true });
      return;
    }

    resetDraftState();
    setIsEditing(false);
  }

  async function applyAvatarChange(options: {
    avatarAsset: SocialProfilePhotoAsset | null;
    clearAvatar: boolean;
  }) {
    if (options.clearAvatar) {
      setPendingAvatar(null);
      setClearAvatar(true);
    } else if (options.avatarAsset) {
      setPendingAvatar(options.avatarAsset);
      setClearAvatar(false);
    } else {
      return;
    }

    setFormError(null);

    if (renderIsEditing) {
      return;
    }

    const { payload } = validateDraft({ ...draft, username: editor.usernameToSave });
    const canAutoSave = Boolean(payload) && !hasDraftChanges;

    if (!canAutoSave) {
      return;
    }

    try {
      const savedProfile = await saveProfile({
        ...payload!,
        avatarAsset: options.avatarAsset,
        clearAvatar: options.clearAvatar,
      });

      triggerPrimaryActionSuccessHaptic();
      if (!isMountedRef.current) {
        return;
      }

      setDraft(buildDraft(savedProfile));
      setPendingAvatar(null);
      setClearAvatar(false);
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      if (!isMountedRef.current) {
        return;
      }

      setFormError(
        error instanceof Error
          ? error.message
          : "We couldn't update your photo. Tap Save to try again.",
      );
    }
  }

  async function applyPickedPhoto(asset: ImagePicker.ImagePickerAsset) {
    let photo: SocialProfilePhotoAsset;
    try {
      photo = await prepareProfilePhoto({ mimeType: asset.mimeType, uri: asset.uri });
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      if (isMountedRef.current) {
        setFormError(error instanceof Error ? error.message : "We couldn't open that picture.");
      }
      return;
    }

    if (isMountedRef.current) {
      await applyAvatarChange({ avatarAsset: photo, clearAvatar: false });
    }
  }

  async function chooseFromLibrary() {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!isMountedRef.current) {
      return;
    }

    setIsPhotoMenuVisible(false);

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

    setIsPhotoMenuVisible(false);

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

  function removePhoto() {
    setIsPhotoMenuVisible(false);
    void applyAvatarChange({ avatarAsset: null, clearAvatar: true });
  }

  function openPhotoActions() {
    if (!renderIsEditing) {
      return;
    }

    triggerNavigationHaptic();
    setIsAccountMenuVisible(false);

    if (process.env.EXPO_OS === "ios") {
      const options = previewAvatarUri
        ? ["Choose from library", "Take photo", "Remove photo", "Cancel"]
        : ["Choose from library", "Take photo", "Cancel"];
      const cancelButtonIndex = options.length - 1;
      const destructiveButtonIndex = previewAvatarUri ? 2 : undefined;

      ActionSheetIOS.showActionSheetWithOptions(
        {
          cancelButtonIndex,
          destructiveButtonIndex,
          options,
          userInterfaceStyle: "dark",
        },
        (buttonIndex) => {
          if (buttonIndex === 0) {
            void chooseFromLibrary();
            return;
          }

          if (buttonIndex === 1) {
            void takePhoto();
            return;
          }

          if (previewAvatarUri && buttonIndex === 2) {
            removePhoto();
          }
        },
      );

      return;
    }

    setIsPhotoMenuVisible((current) => !current);
  }

  function handleExitPreview() {
    setIsAccountMenuVisible(false);
    void exitReviewerPreview().then(() => {
      router.replace("/sign-in");
    });
  }

  function handleSignOut() {
    setIsAccountMenuVisible(false);
    void signOut().then(() => {
      router.replace("/sign-in");
    });
  }

  function confirmSignOut() {
    triggerNavigationHaptic();
    setIsAccountMenuVisible(false);
    Alert.alert("Sign out?", "You’ll need to sign in again to manage your AddOne boards.", [
      {
        style: "cancel",
        text: "Cancel",
      },
      {
        style: "destructive",
        text: "Sign out",
        onPress: handleSignOut,
      },
    ]);
  }

  function openAccountMenu() {
    if (!canOpenAccountMenu || accountActionCount <= 1) {
      return;
    }

    triggerNavigationHaptic();
    setIsPhotoMenuVisible(false);

    if (process.env.EXPO_OS === "ios") {
      const actions: Array<{
        destructive?: boolean;
        label: string;
        onPress: () => void;
      }> = [];

      if (isReviewerPreview) {
        actions.push({
          label: "Exit preview",
          onPress: handleExitPreview,
        });
      }

      if (mode === "cloud") {
        actions.push({
          destructive: true,
          label: "Sign out",
          onPress: handleSignOut,
        });
      }

      const options = [...actions.map((action) => action.label), "Cancel"];
      const destructiveButtonIndex = actions.findIndex((action) => action.destructive);
      const cancelButtonIndex = options.length - 1;

      ActionSheetIOS.showActionSheetWithOptions(
        {
          cancelButtonIndex,
          destructiveButtonIndex: destructiveButtonIndex >= 0 ? destructiveButtonIndex : undefined,
          options,
          userInterfaceStyle: "dark",
        },
        (buttonIndex) => {
          const action = actions[buttonIndex];
          if (action) {
            action.onPress();
          }
        },
      );

      return;
    }

    setIsAccountMenuVisible((current) => !current);
  }

  async function handleSave() {
    // Joined: the username saved is the current handle, unchanged; the name
    // shown in the community is never taken from first + last name.
    const { errors, payload } = validateDraft({ ...draft, username: editor.usernameToSave });
    setFieldErrors(errors);
    setFormError(null);
    Keyboard.dismiss();

    if (!payload) {
      triggerPrimaryActionFailureHaptic();
      return;
    }

    try {
      const savedProfile = await saveProfile({
        ...payload,
        avatarAsset: pendingAvatar,
        clearAvatar,
      });

      triggerPrimaryActionSuccessHaptic();
      if (!isMountedRef.current) {
        return;
      }

      setDraft(buildDraft(savedProfile));
      setPendingAvatar(null);
      setClearAvatar(false);

      if (returnToFriendsAfterEditRef.current) {
        returnToFriends();
        return;
      }

      setIsEditing(false);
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
            : error instanceof Error
              ? error.message
              : "We couldn't save your profile.",
      );
    }
  }

  return (
    <ScreenScrollView
      contentMaxWidth={520}
      contentContainerStyle={{paddingTop:renderIsEditing && process.env.EXPO_OS !== "web" ? 5 : 20}}
      bottomInset={bottomInset}
      header={
        <ProfilePageHeader
          helperText={introCopy}
          isEditing={renderIsEditing}
          onCancel={cancelEditMode}
          onSave={() => void handleSave()}
          saveDisabled={!hasUnsavedChanges || isLoading}
          saveLoading={isSaving}
        />
      }
    >
      <ScreenSection style={{ gap: 16 }}>
        <GlassCard
          style={{
            backgroundColor: theme.materials.panel.fill,
            borderColor: profileNeedsSetup ? withAlpha(theme.colors.accentAmber, 0.26) : undefined,
            gap: 14,
            paddingHorizontal: 18,
            paddingVertical: 18,
            position: "relative",
          }}
        >
          {showEditAction || canOpenAccountMenu ? (
            <View
              pointerEvents="box-none"
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                right: 14,
                zIndex: 2,
                alignItems: "flex-end",
                justifyContent: "center",
                gap: 8,
              }}
            >
              <View style={{ alignItems: "center", gap: 8 }}>
                {showEditAction ? <ProfileEditActionButton attention={profileNeedsSetup} onPress={openEditMode} /> : null}
                {canOpenAccountMenu ? (
                  <AccountOverflowButton
                    icon={
                      singleAccountAction === "sign-out"
                        ? "log-out-outline"
                        : singleAccountAction === "exit-preview"
                          ? "eye-off-outline"
                          : undefined
                    }
                    isOpen={isAccountMenuVisible}
                    onPress={
                      singleAccountAction === "sign-out"
                        ? confirmSignOut
                        : singleAccountAction === "exit-preview"
                          ? handleExitPreview
                          : openAccountMenu
                    }
                  />
                ) : null}
              </View>
              {process.env.EXPO_OS !== "ios" && isAccountMenuVisible ? (
                <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)}>
                  <View
                    style={{
                      width: 180,
                      gap: 8,
                      borderRadius: theme.radius.sheet,
                      borderCurve: "continuous",
                      borderWidth: 1,
                      borderColor: withAlpha(theme.colors.textPrimary, 0.08),
                      backgroundColor: withAlpha(theme.colors.bgElevated, 0.82),
                      padding: 10,
                    }}
                  >
                    {isReviewerPreview ? (
                      <AccountMenuAction icon="eye-off-outline" label="Exit preview" onPress={handleExitPreview} />
                    ) : null}
                    {mode === "cloud" ? (
                      <AccountMenuAction destructive icon="log-out-outline" label="Sign out" onPress={handleSignOut} />
                    ) : null}
                  </View>
                </Animated.View>
              ) : null}
            </View>
          ) : null}

          <View
            style={{
              alignItems: "center",
              flexDirection: "row",
              gap: 14,
              paddingRight: profileActionPaddingRight,
            }}
          >
            <View
              style={{
                alignItems: "center",
                flexDirection: "row",
                flex: 1,
                gap: 14,
                minWidth: 0,
              }}
            >
              <View>
                <View style={{ position: "relative" }}>
                  <AvatarPreview
                    fallbackDisplayName={avatarFallbackDisplayName}
                    firstName={draft.firstName}
                    lastName={draft.lastName}
                    size={width < 360 ? 60 : 72}
                    uri={previewAvatarUri}
                  />
                  {renderIsEditing ? (
                    <Pressable
                      accessibilityLabel="Change profile photo" accessibilityRole="button" hitSlop={5}
                      onPress={openPhotoActions}
                      style={{
                        alignItems: "center",
                        justifyContent: "center",
                        position: "absolute",
                        right: -4,
                        bottom: -4,
                        width: 34,
                        height: 34,
                        borderRadius: 17,
                        borderWidth: 1,
                        borderColor: withAlpha(theme.colors.textPrimary, 0.08),
                        backgroundColor: withAlpha(theme.colors.bgBase, 0.74),
                      }}
                    >
                      <Ionicons color={theme.colors.textPrimary} name="camera-outline" size={16} />
                    </Pressable>
                  ) : null}
                </View>
              </View>

              <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
                <Text
                  numberOfLines={2}
                  selectable
                  style={{
                    color: isPreviewNamePlaceholder ? theme.colors.textSecondary : theme.colors.textPrimary,
                    fontFamily: theme.typography.title.fontFamily,
                    fontSize: 22,
                    fontWeight: "600",
                    letterSpacing: -0.45,
                    lineHeight: 27,
                  }}
                >
                  {previewName}
                </Text>
                <Text
                  selectable
                  style={{
                    color: isPreviewUsernamePlaceholder ? theme.colors.textSecondary : theme.colors.accentAmber,
                    fontFamily: theme.typography.label.fontFamily,
                    fontSize: theme.typography.label.fontSize,
                    lineHeight: theme.typography.label.lineHeight,
                  }}
                >
                  {previewUsername ? `@${previewUsername}` : "@username"}
                </Text>
                <View style={{ paddingTop: 2 }}>
                  <Text
                    selectable
                    style={{
                      color: isPreviewEmailPlaceholder ? theme.colors.textMuted : theme.colors.textSecondary,
                      fontFamily: theme.typography.body.fontFamily,
                      fontSize: 13,
                      lineHeight: 18,
                      flexShrink: 1,
                    }}
                  >
                    {previewEmail}
                  </Text>
                </View>
              </View>
            </View>
          </View>

          {renderIsEditing && isPhotoMenuVisible ? (
            <>
              <View style={{ height: 1, backgroundColor: withAlpha(theme.colors.textPrimary, 0.06) }} />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <PhotoActionPill icon="images-outline" label="Library" onPress={() => void chooseFromLibrary()} />
                {canTakePhoto() ? <PhotoActionPill icon="camera-outline" label="Camera" onPress={() => void takePhoto()} /> : null}
                {previewAvatarUri ? <PhotoActionPill destructive icon="trash-outline" label="Remove" onPress={removePhoto} /> : null}
              </View>
            </>
          ) : null}
        </GlassCard>

        {isLoading ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 4, paddingVertical: 4 }}>
            <ActivityIndicator color={theme.colors.accentAmber} />
            <HelperCopy>Loading profile…</HelperCopy>
          </View>
        ) : renderIsEditing ? (
          <>
            <GlassCard
              style={{
                backgroundColor: theme.materials.panel.fill,
                gap: 14,
                paddingHorizontal: 18,
                paddingVertical: 18,
              }}
            >
              <View style={{ flexDirection: isNarrow ? "column" : "row", gap: 12 }}>
                <View style={{ flex: 1 }}>
                  <FormField
                    error={fieldErrors.firstName}
                    label="First name"
                    maxLength={40}
                    onChangeText={(value) => {
                      setDraft((current) => ({ ...current, firstName: value }));
                      setFieldErrors((current) => ({ ...current, firstName: undefined }));
                      setFormError(null);
                    }}
                    placeholder="First name"
                    textContentType="givenName"
                    value={draft.firstName}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <FormField
                    error={fieldErrors.lastName}
                    label="Last name"
                    maxLength={40}
                    onChangeText={(value) => {
                      setDraft((current) => ({ ...current, lastName: value }));
                      setFieldErrors((current) => ({ ...current, lastName: undefined }));
                      setFormError(null);
                    }}
                    placeholder="Last name"
                    textContentType="familyName"
                    value={draft.lastName}
                  />
                </View>
              </View>

              {communityIdentity ? (
                <View style={{ gap: 8 }}>
                  <HelperCopy>First and last name are private. They aren't shown on your boards.</HelperCopy>
                  <FieldHeader label="Name on your boards" />
                  <View
                    accessibilityLabel={`Name on your boards: ${communityIdentity.displayName}`}
                    style={{
                      backgroundColor: withAlpha(theme.colors.bgBase, 0.72),
                      borderColor: withAlpha(theme.colors.textPrimary, 0.08),
                      borderRadius: 12,
                      borderWidth: 1,
                      gap: 2,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                    }}
                  >
                    <Text selectable style={{ color: theme.colors.textPrimary, fontFamily: theme.typography.body.fontFamily, fontSize: 16 }}>
                      {communityIdentity.displayName}
                    </Text>
                  </View>
                  <Link href={communityIdentity.editHref as ComponentProps<typeof Link>["href"]} asChild>
                    <Pressable accessibilityRole="link" style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, paddingVertical: 4 })}>
                      <Text style={{ color: theme.colors.accentSuccess, fontFamily: theme.typography.label.fontFamily, fontSize: 14 }}>
                        Everyone can see it. Change it
                      </Text>
                    </Pressable>
                  </Link>
                </View>
              ) : (
              <View style={{ gap: 8 }}>
                <FieldHeader error={fieldErrors.username} label="Username" />
                <View
                  style={{
                    alignItems: "center",
                    flexDirection: "row",
                    gap: 10,
                  }}
                >
                  <View
                    style={{
                      alignItems: "center",
                      justifyContent: "center",
                      width: 18,
                      minHeight: 56,
                    }}
                  >
                    <Text
                      style={{
                        color: theme.colors.textSecondary,
                        fontFamily: theme.typography.body.fontFamily,
                        fontSize: 15,
                        lineHeight: 18,
                      }}
                    >
                      @
                    </Text>
                  </View>

                  <TextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={20}
                    onChangeText={(value) => {
                      setDraft((current) => ({
                        ...current,
                        username: value.replace(/\s+/g, "").toLowerCase(),
                      }));
                      setFieldErrors((current) => ({ ...current, username: undefined }));
                      setFormError(null);
                    }}
                    placeholder="username"
                    placeholderTextColor={theme.colors.textMuted}
                    style={{
                      backgroundColor: withAlpha(theme.colors.bgBase, 0.72),
                      borderColor: fieldErrors.username
                        ? withAlpha(theme.colors.statusErrorMuted, 0.28)
                        : withAlpha(theme.colors.textPrimary, 0.08),
                      borderRadius: 12,
                      borderWidth: 1,
                      color: theme.colors.textPrimary,
                      flex: 1,
                      fontFamily: theme.typography.body.fontFamily,
                      fontSize: theme.typography.body.fontSize,
                      fontWeight: "400",
                      letterSpacing: 0,
                      paddingHorizontal: 16,
                      paddingVertical: 14,
                    }}
                    textContentType="username"
                    value={draft.username}
                  />
                </View>

                <HelperCopy>3-20 lowercase letters, numbers, or underscores.</HelperCopy>
              </View>
              )}
            </GlassCard>

            {formError ? (
              <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)}>
                <InlineFeedback message={formError} />
              </Animated.View>
            ) : null}
          </>
        ) : (
          <>
            <View style={{ gap: 2, paddingHorizontal: 4, paddingTop: 6 }}>
              {!isReviewerPreview && showsProfileAddBoard(devices.length) ? (
                // Several boards per account (C2): always here below the cap, so a person with
                // one board (whose Home has no add page) can add another.
                <LegalEntryRow icon="add" onPress={() => void startBoardSetup()} title={unfinishedSetup ? "Finish board setup" : "Add a board"} />
              ) : null}
              {communityMe?.available ? (
                <LegalEntryRow
                  href={"/community/profile" as ComponentProps<typeof Link>["href"]}
                  icon="people-outline"
                  title={communityMe.joined ? "Your name and blocked people" : "Blocked people"}
                />
              ) : null}
              <LegalEntryRow href="/privacy" icon="shield-checkmark-outline" title="Privacy policy" />
              <LegalEntryRow href="/terms" icon="document-text-outline" title="Terms of use" />
              <LegalEntryRow href={"/email-preferences" as ComponentProps<typeof Link>["href"]} icon="mail-outline" title="Email preferences" />
              <LegalEntryRow href="/support" icon="chatbubble-ellipses-outline" title="Support" />
            </View>
          </>
        )}
      </ScreenSection>
    </ScreenScrollView>
  );
}
