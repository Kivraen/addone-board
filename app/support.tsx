import { theme } from "@/constants/theme";
import { HeaderBackButton } from "@/components/app/header-back-button";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { LegalActionButton, LegalBodyCopy, LegalCard, LegalPage, LegalSectionTitle } from "@/components/app/legal-page";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";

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
  const [status, setStatus] = useState<string | null>(null);

  return (
    <ScreenScrollView contentContainerStyle={{ paddingTop: process.env.EXPO_OS === "web" ? theme.layout.scrollTop : 5 }} contentMaxWidth={560} safeAreaEdges={["top", "left", "right", "bottom"]}>
      <ScreenSection style={{ gap: 18 }}>
        <HeaderBackButton fallbackHref="/profile" />
        <LegalPage
          intro="Use this page for device help, onboarding issues, account questions, product notes, and account deletion."
          title="Support"
        >
          <LegalCard>
            <LegalSectionTitle>Contact</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                Email support is for help you need back from us: device issues, onboarding blockers, account problems, or anything
                that feels broken.
              </LegalBodyCopy>
              <LegalActionButton
                label="Email support"
                onPress={() => {
                  setStatus(null);
                  void Linking.openURL(buildSupportMailto()).catch(async () => {
                    await Clipboard.setStringAsync(`${ADDONE_SUPPORT_EMAIL}\n${buildSupportMailto()}`);
                    setStatus("Mail could not open, so the support address and request were copied instead.");
                  });
                }}
              />
              <LegalActionButton
                label="Send feedback"
                onPress={() => {
                  setStatus(null);
                  void Linking.openURL(buildFeedbackMailto()).catch(async () => {
                    await Clipboard.setStringAsync(`${ADDONE_SUPPORT_EMAIL}\n${buildFeedbackMailto()}`);
                    setStatus("Mail could not open, so the feedback address and draft were copied instead.");
                  });
                }}
                secondary
              />
              {status ? <LegalBodyCopy>{status}</LegalBodyCopy> : null}
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Account deletion</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                To delete your AddOne account and account data, start the in-app deletion request here. The deletion screen
                explains the 7-day schedule, device reset behavior, and what may be retained for legal or operational reasons.
              </LegalBodyCopy>
              <LegalActionButton
                destructive
                label="Delete account"
                onPress={() => {
                  router.push("/account-deletion");
                }}
              />
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Support boundary</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                AddOne support is provided on a reasonable-efforts basis for launch. We do not promise a guaranteed response
                time, service level agreement, or emergency, health, or safety response channel.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>What to include</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                For faster support, send the exact screen you saw, the device name, and what you expected to happen.
              </LegalBodyCopy>
              <LegalBodyCopy>
                Send feedback when nothing is broken and you just want to share ideas, polish notes, or reactions after using the
                app.
              </LegalBodyCopy>
            </View>
          </LegalCard>
        </LegalPage>
      </ScreenSection>
    </ScreenScrollView>
  );
}
