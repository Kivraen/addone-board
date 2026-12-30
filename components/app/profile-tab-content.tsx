import { useRef } from "react";
import * as Clipboard from "expo-clipboard";
import { type Href, useRouter } from "expo-router";
import { Share, Text, useWindowDimensions, View } from "react-native";

import { BarButton, StudioTitle } from "@/components/app/studio-controls";
import { Avatar } from "@/components/community/community-ui";
import { useStacked } from "@/components/community/people-cards";
import { TextBar } from "@/components/community/people-loading";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCommunityMe } from "@/hooks/use-community";
import { useMyColor } from "@/hooks/use-my-color";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { useWaitingUpdates } from "@/hooks/use-waiting-updates";
import { personShareLink } from "@/lib/community/links";
import { SETTINGS_PATH } from "@/lib/device-routes";
import { askFirst, showToast, untilSheetLeft } from "@/lib/dialog";
import { friendColorName } from "@/lib/friend-color";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { failures } from "@/lib/observability";
import { webAppAddress } from "@/lib/web-app";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";

interface ProfileTabContentProps {
  bottomInset?: number;
}

export function ProfileTabContent({ bottomInset = theme.layout.tabScrollBottom }: ProfileTabContentProps) {
  const router = useRouter();
  const wide = isWideWebLayout(useWindowDimensions().width);
  const stacked = useStacked();
  const { exitReviewerPreview, isReviewerPreview, mode, signOut, userEmail } = useAuth();
  const { isComplete, isLoading: isLoadingProfile, isProfileKnown, isProfileOutOfReach, profile, retryProfile } = useSocialProfile();
  const isLoading = isLoadingProfile || !isProfileKnown;
  const { isLoading: isLoadingCommunity, me: communityMe } = useCommunityMe();
  const myColor = useMyColor();
  const updates = useWaitingUpdates();

  const isSigningOut = useRef(false);

  const joined = Boolean(communityMe?.available && communityMe.joined);
  const previewUsername = profile.username ?? "";
  const previewAvatarUri = profile.avatarUrl;
  const profileNeedsSetup = !isLoading && !isComplete;
  const previewName = ((joined && communityMe?.displayName) || profile.displayName).trim() || "Your name";
  const faceName = isLoading ? null : isComplete ? previewName : "AddOne";
  const email = mode === "cloud" ? userEmail?.trim() || null : "you@example.com";

  function openEditMode() {
    triggerNavigationHaptic();
    router.push("/profile/edit" as Href);
  }

  /** The page others follow me from. */
  async function sharePage(handle: string) {
    const link = personShareLink(handle, { origin: webAppAddress() });
    if (process.env.EXPO_OS === "web") {
      await Clipboard.setStringAsync(link);
      showToast("Link copied");
      return;
    }
    await Share.share(process.env.EXPO_OS === "ios" ? { url: link } : { message: link }).catch((error) => failures.note(error, "share"));
  }

  // Signing out and leaving the sample open no page here: app/(app)/_layout.tsx goes to the sign-in
  // page by itself. Going there from here as well showed that page twice.

  function confirmSignOut() {
    if (isSigningOut.current) return;
    triggerNavigationHaptic();
    void askFirst({ title: "Sign out?", body: "Your boards keep working. Sign in again to see them here.", confirm: "Sign out" }).then((yes) => {
      if (!yes || isSigningOut.current) return;
      isSigningOut.current = true;
      // Once the question has left: iOS opens no page before that, and Profile would go blank meanwhile.
      // Not stopped when Profile goes away: the answer was yes.
      setTimeout(() => void signOut().finally(() => (isSigningOut.current = false)), untilSheetLeft());
    });
  }

  // While it loads, everything already has its place: nothing on this page moves.
  const editButton = isProfileOutOfReach ? (
    <Button compact label="Try again" onPress={() => void retryProfile()} tone="secondary" />
  ) : isLoading ? (
    <View style={{ width: 62, height: 34 }} />
  ) : (
    <Button accessibilityLabel="Edit profile" compact label={profileNeedsSetup ? "Finish" : "Edit"} onPress={openEditMode} tone={profileNeedsSetup ? "primary" : "secondary"} />
  );
  const shownAs = (
    <View style={wide ? { gap: 4 } : { flex: 1, minWidth: 0, gap: 2 }}>
      {isProfileOutOfReach ? (
        <Text style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22 }}>Your profile couldn't be loaded.</Text>
      ) : isLoading ? (
        <>
          <TextBar bar={15} line={wide ? 36 : 27} width={148} />
          <TextBar bar={10} line={20} width={96} />
        </>
      ) : (
        <Text
          numberOfLines={2}
          selectable
          style={{
            color: theme.colors.textPrimary,
            fontSize: wide ? 30 : 22,
            lineHeight: wide ? 36 : 27,
            fontWeight: "600",
            letterSpacing: wide ? -0.9 : -0.6,
          }}
        >
          {previewName}
        </Text>
      )}
      {[previewUsername ? `@${previewUsername}` : null, email].map((line) =>
        line ? (
          <Text key={line} numberOfLines={1} selectable style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, letterSpacing: -0.15 }}>
            {line}
          </Text>
        ) : null,
      )}
    </View>
  );
  const settingsButton = (
    <BarButton dot={updates > 0} icon="settings" label={updates ? "Settings, update available" : "Settings"} onPress={() => router.push(SETTINGS_PATH)} />
  );
  const groups = (
    <>
      {isLoadingCommunity || communityMe?.available ? (
        <SettingsGroup title="People">
          {isLoadingCommunity || (joined && communityMe?.handle) ? <SettingsRow onPress={communityMe?.handle ? () => void sharePage(communityMe.handle!) : undefined} plain title="Invite a friend" /> : null}
          {myColor.available ? <SettingsRow onPress={() => router.push("/profile/color" as Href)} title="Your color" value={friendColorName(myColor.color)} /> : null}
          <SettingsRow onPress={() => router.push("/community/profile" as Href)} title="Blocked people" />
        </SettingsGroup>
      ) : null}

      {isReviewerPreview || mode === "cloud" ? (
        <SettingsGroup title="Account">
          {isReviewerPreview ? <SettingsRow onPress={() => void exitReviewerPreview()} plain title="Leave the sample" /> : null}
          {mode === "cloud" ? <SettingsRow onPress={confirmSignOut} plain title="Sign out" /> : null}
          {mode === "cloud" ? <SettingsRow destructive onPress={() => router.push("/account-deletion")} title="Delete account" /> : null}
        </SettingsGroup>
      ) : null}
    </>
  );

  if (wide) {
    return (
      <ScreenScrollView
        {...WIDE_PAGE}
      >
        <View style={{ gap: 40 }}>
          <View style={{ minHeight: 48, justifyContent: "center" }}>
            <StudioTitle action={settingsButton} title="Profile" />
          </View>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 72 }}>
            <View style={{ width: 320, gap: 24, alignItems: "flex-start" }}>
              <Avatar name={faceName} size={128} url={previewAvatarUri} />
              {shownAs}
              {editButton}
            </View>
            <View style={{ flex: 1, minWidth: 0, maxWidth: 720, gap: 28 }}>{groups}</View>
          </View>
        </View>
      </ScreenScrollView>
    );
  }

  return (
    <ScreenScrollView bottomInset={bottomInset} contentMaxWidth={520} tabTop={{ action: settingsButton, title: "Profile" }}>
      <ScreenSection style={{ gap: 32, paddingTop: 24 }}>
        {stacked ? (
          // With large text the name needs the whole width.
          <View key="stacked" style={{ gap: 14 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Avatar name={faceName} size={72} url={previewAvatarUri} />
              {editButton}
            </View>
            <View style={{ flexDirection: "row" }}>{shownAs}</View>
          </View>
        ) : (
          // A key of its own: with the parts of the other one, the text size changed while away pushed Edit off the page.
          <View key="row" style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
            <Avatar name={faceName} size={72} url={previewAvatarUri} />
            {shownAs}
            {editButton}
          </View>
        )}
        {groups}
      </ScreenSection>
    </ScreenScrollView>
  );
}
