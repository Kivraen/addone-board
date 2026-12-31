import { useRef } from "react";
import * as Clipboard from "expo-clipboard";
import { type Href, useRouter } from "expo-router";
import { Share, Text, useWindowDimensions, View } from "react-native";

import { ProfileFace } from "@/components/app/profile-face";
import { BarButton, StudioTitle } from "@/components/app/studio-controls";
import { useStacked } from "@/components/community/people-cards";
import { TextBar } from "@/components/community/people-loading";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { Press } from "@/components/ui/press";
import { Said, useSaid } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useBlockedPeople, useCommunityMe, useCommunityPerson } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { useMyColor } from "@/hooks/use-my-color";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { useWaitingUpdates } from "@/hooks/use-waiting-updates";
import { personRoute, personShareLink } from "@/lib/community/links";
import { SETTINGS_PATH } from "@/lib/device-routes";
import { withAlpha } from "@/lib/color";
import { askFirst, untilSheetLeft } from "@/lib/dialog";
import { FRIEND_COLORS, friendColorName } from "@/lib/friend-color";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { failures } from "@/lib/observability";
import { daysDoneLine } from "@/lib/profile-days";
import { say } from "@/lib/said";
import { webAppAddress } from "@/lib/web-app";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";

/** Longer, or with large text, an email address gets a line of its own: it is never cut. */
const SHORT_EMAIL = 24;

/** My color, as the light it is on a friend's board. Automatic is a little of each of the four. */
function ColorLight({ color }: { color: string | null }) {
  if (color) return <View style={{ width: 22, height: 22, borderRadius: 6, borderCurve: "continuous", backgroundColor: color, boxShadow: `0 0 12px 1px ${withAlpha(color, 0.4)}` }} />;
  return (
    <View style={{ width: 22, height: 22, flexDirection: "row", flexWrap: "wrap", gap: 2 }}>
      {FRIEND_COLORS.slice(0, 4).map((one) => (
        <View key={one.color} style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: one.color }} />
      ))}
    </View>
  );
}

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
  const { devices, isLoading: isLoadingBoards } = useDevices();
  const { blocked, problem: blockedProblem } = useBlockedPeople(communityMe?.available === true);
  const invited = useSaid("invite");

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
      say("invite", "Link copied");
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

  const handle = joined ? (communityMe?.handle ?? null) : null;
  // Read ahead: "How others see you" then slides in with its content.
  useCommunityPerson(handle);
  const daysDone = daysDoneLine(devices);
  const align = wide ? "left" : "center";
  const line = { fontSize: 15, letterSpacing: -0.15, lineHeight: 20, textAlign: align } as const;

  // While it loads, everything already has its place: nothing on this page moves.
  const face = <ProfileFace isReady={!isLoading} name={faceName} onUnfinished={profileNeedsSetup ? openEditMode : null} size={wide ? 128 : 116} url={previewAvatarUri} />;
  const shownAs = (
    <View style={{ alignSelf: "stretch" }}>
      <View style={{ alignItems: wide ? "flex-start" : "center", gap: 3 }}>
        {isProfileOutOfReach ? (
          <Text style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, textAlign: align }}>Your profile couldn't be loaded.</Text>
        ) : isLoading ? (
          <>
            <TextBar bar={18} line={34} width={168} />
            <TextBar bar={11} line={21} width={104} />
          </>
        ) : (
          <>
            <Text
              accessibilityRole="header"
              numberOfLines={2}
              selectable
              style={{ color: theme.colors.textPrimary, fontSize: wide ? 30 : 28, lineHeight: wide ? 36 : 34, fontWeight: "600", letterSpacing: -0.9, textAlign: align }}
            >
              {previewName}
            </Text>
            {previewUsername ? (
              <Text numberOfLines={1} selectable style={{ color: theme.colors.textSecondary, fontSize: 16, lineHeight: 21, letterSpacing: -0.25 }}>
                {`@${previewUsername}`}
              </Text>
            ) : null}
          </>
        )}
        {daysDone || isLoadingBoards ? <Text style={{ ...line, color: theme.colors.textTertiary, paddingTop: 5 }}>{daysDone ?? " "}</Text> : null}
      </View>
      {/* As wide as the page: in a column that centers it would be measured without a width. */}
      <Said center={!wide} of="photo" top={7} />
    </View>
  );
  const buttons = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, justifyContent: wide ? "flex-start" : "center" }}>
      {isProfileOutOfReach ? (
        <Button compact label="Try again" onPress={() => void retryProfile()} tone="secondary" />
      ) : isLoading ? (
        <View style={{ width: 98, height: 34 }} />
      ) : (
        <Button compact label={profileNeedsSetup ? "Finish your profile" : "Edit name"} onPress={openEditMode} tone={profileNeedsSetup ? "primary" : "secondary"} />
      )}
      {isLoadingCommunity || handle ? (
        <Button compact label="Invite a friend" onPress={() => (handle ? void sharePage(handle) : undefined)} said={invited?.text ?? null} tone="secondary" />
      ) : null}
    </View>
  );
  const settingsButton = (
    <BarButton dot={updates > 0} icon="settings" label={updates ? "Settings, update available" : "Settings"} onPress={() => router.push(SETTINGS_PATH)} />
  );
  const groups = (
    <>
      {isLoadingCommunity || communityMe?.available ? (
        <SettingsGroup title="People">
          {isLoadingCommunity || handle ? <SettingsRow onPress={() => (handle ? router.push(personRoute(handle) as Href) : undefined)} title="How others see you" /> : null}
          {myColor.available || myColor.isLoading ? (
            <SettingsRow accessibilityLabel={`Your color, ${friendColorName(myColor.color)}`} onPress={() => router.push("/profile/color" as Href)} title="Your color" trailing={<ColorLight color={myColor.color} />} />
          ) : null}
          {/* Only with somebody on it. When the list couldn't be read, its page says so. */}
          {blocked.length > 0 || blockedProblem ? <SettingsRow onPress={() => router.push("/community/profile" as Href)} title="Blocked people" value={blocked.length > 0 ? String(blocked.length) : undefined} /> : null}
        </SettingsGroup>
      ) : null}

      {isReviewerPreview || mode === "cloud" ? (
        <SettingsGroup title="Account">
          {email ? <SettingsRow {...(stacked || email.length > SHORT_EMAIL ? { detail: email } : { value: email })} title="Email" /> : null}
          {isReviewerPreview ? <SettingsRow onPress={() => void exitReviewerPreview()} plain title="Leave the sample" /> : null}
          {mode === "cloud" ? <SettingsRow onPress={confirmSignOut} plain title="Sign out" /> : null}
        </SettingsGroup>
      ) : null}

      {/* Words, not a row: hardly anybody needs it, and right under "Sign out" it was easy to hit by mistake. Apple wants it easy to find, so it stays on this page. */}
      {mode === "cloud" ? (
        <Press accessibilityRole="button" onPress={() => router.push("/account-deletion")} style={{ alignSelf: "center", minHeight: 44, justifyContent: "center", paddingHorizontal: 20 }}>
          <Text style={{ color: theme.colors.textTertiary, fontSize: 15, lineHeight: 20, letterSpacing: -0.15, textAlign: "center" }}>Delete account</Text>
        </Press>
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
              {face}
              {shownAs}
              {buttons}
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
        <View style={{ alignItems: "center", gap: 16 }}>
          {face}
          {shownAs}
          {buttons}
        </View>
        {groups}
      </ScreenSection>
    </ScreenScrollView>
  );
}
