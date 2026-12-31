import { nativeBuildVersion } from "expo-application";
import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Platform, View } from "react-native";

import { Body, Button, CommunityScreen, Notice, StateCard } from "@/components/community/community-ui";
import { TextField } from "@/components/ui/text-field";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { writeMail } from "@/lib/mail-draft";
import { failures } from "@/lib/observability";
import { PROBLEM_MESSAGE_MAX, problemDetails, problemMail } from "@/lib/problem-report-core";
import { sendProblemReport } from "@/lib/supabase/problem-reports";

const isBrowser = process.env.EXPO_OS === "web";

/** Say what went wrong, press Send. Signed out, it becomes a mail draft. */
export default function ReportProblemRoute() {
  // Another account can sign in in a second tab. Its page starts empty.
  const { user } = useAuth();
  return <ReportProblem key={user?.id ?? "signed-out"} />;
}

function ReportProblem() {
  const router = useRouter();
  const { mode, user, userEmail } = useAuth();
  const { devices } = useDevices();
  const [failure] = useState(() => failures.last());
  const [message, setMessage] = useState("");
  const [state, setState] = useState<"writing" | "sending" | "sent" | "limit" | "failed">("writing");
  const canSend = mode === "cloud" && Boolean(user);

  const attached = [
    canSend ? "your email address" : null,
    "the app version",
    isBrowser ? "your browser" : "your phone’s system version",
    devices.some((device) => !device.inApp) ? "your boards’ firmware" : null,
    failure ? "the last error" : null,
  ].filter((item) => item !== null);

  const details = () =>
    problemDetails({
      appVersion: Constants.expoConfig?.version ?? "unknown",
      build: isBrowser ? "browser" : nativeBuildVersion,
      device: isBrowser ? navigator.userAgent : `${Platform.OS} ${Platform.Version}`,
      failure,
      boards: devices,
    });
  const sendByMail = () => writeMail(problemMail(ADDONE_SUPPORT_EMAIL, message, details()));
  const back = () => (router.canGoBack() ? router.back() : router.replace("/support"));

  async function send() {
    if (!canSend) {
      sendByMail();
      return;
    }
    setState("sending");
    try {
      const status = await sendProblemReport(message, details());
      setState(status === "ok" ? "sent" : "limit");
      if (status === "ok") triggerPrimaryActionSuccessHaptic();
      else triggerPrimaryActionFailureHaptic();
    } catch {
      triggerPrimaryActionFailureHaptic();
      setState("failed");
    }
  }

  return (
    <CommunityScreen fallbackHref="/support" title="Report a problem">
      {state === "sent" ? (
        <StateCard
          actionLabel="Done"
          body={userEmail ? `Thank you. If we have a question, we’ll write to ${userEmail}.` : "Thank you."}
          icon="checkCircle"
          onAction={back}
          title="Report sent"
        />
      ) : (
        <>
          <TextField
            editable={state !== "sending"}
            helper="What you did, what you saw and what you expected."
            label="What went wrong?"
            maxLength={PROBLEM_MESSAGE_MAX}
            multiline
            onChangeText={setMessage}
            style={{ minHeight: 140, paddingTop: 14, textAlignVertical: "top" }}
            value={message}
          />
          {state === "failed" ? <Notice text="The report wasn’t sent. Try again, or send it by email." tone="error" /> : null}
          {state === "limit" ? <Notice text="That’s the most reports for one day. Send this one by email." tone="error" /> : null}
          <View style={{ gap: 16 }}>
            <Button
              disabled={message.trim().length === 0}
              label={canSend ? "Send" : "Write an email"}
              loading={state === "sending"}
              onPress={() => void send()}
            />
            {state === "failed" || state === "limit" ? <Button label="Send by email" onPress={sendByMail} tone="secondary" /> : null}
            <Body center tone="quiet">
              {`Also sent: ${attached.slice(0, -1).join(", ")} and ${attached.at(-1)}.`}
            </Body>
          </View>
        </>
      )}
    </CommunityScreen>
  );
}
