import { CommunityScreen } from "@/components/community/community-ui";
import { GeneralSettings } from "@/components/settings/general-settings";

/** The settings without a board's own: the gear on Profile, also for someone who has no board. */
export default function SettingsRoute() {
  return (
    <CommunityScreen fallbackHref="/profile" title="Settings">
      <GeneralSettings />
    </CommunityScreen>
  );
}
