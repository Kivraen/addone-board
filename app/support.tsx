import { type Href, useRouter } from "expo-router";

import { Body, CommunityScreen } from "@/components/community/community-ui";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { writeMail } from "@/lib/mail-draft";

function buildFeedbackMailto() {
  const subject = encodeURIComponent("AddOne product feedback");
  const body = encodeURIComponent(
    "Hi AddOne,\n\nI have product feedback from the app.\n\nWhat I was trying to do:\n\nWhat happened:\n\nWhat I expected:\n",
  );

  return `mailto:${ADDONE_SUPPORT_EMAIL}?subject=${subject}&body=${body}`;
}

function buildSupportMailto() {
  const subject = encodeURIComponent("AddOne support request");
  const body = encodeURIComponent(
    "Hi AddOne,\n\nI need help with my account or device.\n\nDevice / username:\n\nWhat happened:\n",
  );

  return `mailto:${ADDONE_SUPPORT_EMAIL}?subject=${subject}&body=${body}`;
}

export default function SupportRoute() {
  const router = useRouter();

  return (
    <CommunityScreen fallbackHref="/profile" title="Support">
      <Body>Say which board it is, what you saw and what you expected. We answer as soon as we can, without a promised time. This isn’t for emergencies.</Body>
      <SettingsGroup>
        <SettingsRow onPress={() => router.push("/report-problem" as Href)} title="Report a problem" />
        <SettingsRow onPress={() => writeMail(buildSupportMailto())} title="Get help by email" />
        <SettingsRow onPress={() => writeMail(buildFeedbackMailto())} title="Send feedback" />
      </SettingsGroup>
      <SettingsGroup footer="Your profile and boards go at once, the account after 7 days.">
        <SettingsRow destructive onPress={() => router.push("/account-deletion")} title="Delete account" />
      </SettingsGroup>
    </CommunityScreen>
  );
}
