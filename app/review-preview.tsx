import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { View } from "react-native";

import { Body, CommunityScreen } from "@/components/community/community-ui";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";

export default function ReviewPreviewRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ activate?: string | string[] }>();
  const { enterReviewerPreview, exitReviewerPreview, isReviewerPreview, status } = useAuth();
  const didAutoEnterRef = useRef(false);

  useEffect(() => {
    const activateParam = Array.isArray(params.activate) ? params.activate[0] : params.activate;
    // Only for someone who is signed out: the sample ends a sign-in on this device, and a link must not do that.
    if (activateParam !== "1" || status !== "signedOut" || didAutoEnterRef.current) {
      return;
    }

    didAutoEnterRef.current = true;
    void enterReviewerPreview().then(() => {
      router.replace("/");
    });
  }, [enterReviewerPreview, params.activate, router, status]);

  async function openSample() {
    await enterReviewerPreview();
    router.replace("/");
  }

  async function leaveSample() {
    await exitReviewerPreview();
    // This page lies on Home: without it, the sample's Home would stay under the next one.
    if (router.canDismiss()) router.dismissAll();
    router.replace("/sign-in");
  }

  return (
    <CommunityScreen fallbackHref={isReviewerPreview ? "/" : "/sign-in"} title="Sample board">
      <View style={{ gap: 14 }}>
        <Body>You see AddOne with a made-up board and made-up people. No account is needed.</Body>
        <Body>Check in, change days and settings, look at People, or go through setup. Nothing is saved, and no real board is connected.</Body>
        {status === "signedIn" ? <Body>Opening it signs you out on this device. Your boards and days stay in your account.</Body> : null}
      </View>
      <View style={{ gap: 10 }}>
        {isReviewerPreview ? (
          <>
            <Button label="Keep looking around" onPress={() => router.replace("/")} />
            <Button label="Leave and go to sign-in" onPress={() => void leaveSample()} tone="secondary" />
          </>
        ) : (
          <Button label="Open the sample" onPress={() => void openSample()} />
        )}
      </View>
    </CommunityScreen>
  );
}
