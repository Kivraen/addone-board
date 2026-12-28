import * as Clipboard from "expo-clipboard";
import { type Href, useRouter } from "expo-router";
import { Text, useWindowDimensions, View } from "react-native";

import { BarButton, StudioTitle } from "@/components/app/studio-controls";
import { BoardVisibilityProfileSection } from "@/components/community/board-visibility-settings-row";
import { Avatar } from "@/components/community/community-ui";
import { TextBar } from "@/components/community/people-loading";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCommunityMe } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { useCheers } from "@/hooks/use-cheers";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { useWaitingUpdates } from "@/hooks/use-waiting-updates";
import { personShareLink } from "@/lib/community/links";
import { SETTINGS_PATH } from "@/lib/device-routes";
import { askFirst, showToast } from "@/lib/dialog";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { webAppAddress } from "@/lib/web-app";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";

interface ProfileTabContentProps {
  bottomInset?: number;
}

export function ProfileTabContent({ bottomInset = theme.layout.tabScrollBottom }: ProfileTabContentProps) {
  const router = useRouter();
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { exitReviewerPreview, isReviewerPreview, mode, signOut, userEmail } = useAuth();
  const { isComplete, isLoading: isLoadingProfile, isProfileKnown, isProfileOutOfReach, profile, retryProfile } = useSocialProfile();
  const isLoading = isLoadingProfile || !isProfileKnown;
  const { devices } = useDevices();
  const { isLoading: isLoadingCommunity, me: communityMe } = useCommunityMe();
  const { cheers } = useCheers();
  const updates = useWaitingUpdates();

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

  async function copyLink(handle: string) {
    await Clipboard.setStringAsync(personShareLink(handle, { origin: webAppAddress() }));
    showToast("Link copied");
  }

  function handleExitPreview() {
    void exitReviewerPreview().then(() => {
      router.replace("/sign-in");
    });
  }

  function handleSignOut() {
    void signOut().then(() => {
      router.replace("/sign-in");
    });
  }

  function confirmSignOut() {
    triggerNavigationHaptic();
    void askFirst({ title: "Sign out?", body: "Your boards keep working. Sign in again to see them here.", confirm: "Sign out" }).then((yes) => {
      if (yes) handleSignOut();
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
      <BoardVisibilityProfileSection devices={devices} />

      {isLoadingCommunity || communityMe?.available ? (
        <SettingsGroup title="People">
          {isLoadingCommunity || (joined && communityMe?.handle) ? <SettingsRow onPress={communityMe?.handle ? () => void copyLink(communityMe.handle!) : undefined} plain title="Copy your link" /> : null}
          {cheers.available ? <SettingsRow onPress={() => router.push("/cheers" as Href)} title="Cheers" /> : null}
          <SettingsRow onPress={() => router.push("/community/profile" as Href)} title="Blocked people" />
        </SettingsGroup>
      ) : null}

      {isReviewerPreview || mode === "cloud" ? (
        <SettingsGroup title="Account">
          {isReviewerPreview ? <SettingsRow onPress={handleExitPreview} plain title="Leave the sample" /> : null}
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
    <ScreenScrollView bottomInset={bottomInset} contentContainerStyle={{ paddingTop: 20 }} contentMaxWidth={520} header={<StudioTitle action={settingsButton} title="Profile" />}>
      <ScreenSection style={{ gap: 32, paddingTop: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
          <Avatar name={faceName} size={72} url={previewAvatarUri} />
          {shownAs}
          {editButton}
        </View>
        {groups}
      </ScreenSection>
    </ScreenScrollView>
  );
}
