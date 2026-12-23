import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";

import { Body, CommunityScreen } from "@/components/community/community-ui";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { showDialog } from "@/lib/dialog";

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

/** Opens a mail draft; without a mail app the address and the draft are copied. */
function writeMail(url: string) {
  void Linking.openURL(url).catch(async () => {
    await Clipboard.setStringAsync(`${ADDONE_SUPPORT_EMAIL}\n${decodeURIComponent(url.split("&body=")[1] ?? "")}`);
    showDialog("No mail app opened", `The address and your draft are copied. Send them to ${ADDONE_SUPPORT_EMAIL}.`);
  });
}

export default function SupportRoute() {
  const router = useRouter();

  return (
    <CommunityScreen fallbackHref="/profile" title="Support">
      <Body>Say which board it is, what you saw and what you expected. We answer as soon as we can, without a promised time. This isn’t for emergencies.</Body>
      <SettingsGroup>
        <SettingsRow onPress={() => writeMail(buildSupportMailto())} title="Get help by email" />
        <SettingsRow onPress={() => writeMail(buildFeedbackMailto())} title="Send feedback" />
      </SettingsGroup>
      <SettingsGroup footer="Removes your account and its data after 7 days.">
        <SettingsRow destructive onPress={() => router.push("/account-deletion")} title="Delete account" />
      </SettingsGroup>
    </CommunityScreen>
  );
}
