import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";

import { LegalBodyCopy } from "@/components/app/legal-page";
import { CommunityScreen } from "@/components/community/community-ui";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
import { showDialog } from "@/lib/dialog";
import { showProblem } from "@/lib/problem-dialog";
import { analytics } from "@/lib/observability";
import {
  AccountDeletionRequestResult,
  requestAccountDeletion,
  requestDeviceFactoryResetFromApp,
} from "@/lib/supabase/addone-repository";

const CONFIRM_PHRASE = "DELETE";

function makeRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback: timestamp-based id; per-device uniqueness within the loop is fine.
  return `acct-del-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function formatTimestamp(value: string | null | undefined) {
  if (!value) {
    return null;
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed);
}

export default function AccountDeletionRoute() {
  const router = useRouter();
  const { signOut, user, userEmail } = useAuth();
  const { devices } = useDevices();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [requestResult, setRequestResult] = useState<AccountDeletionRequestResult | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const signedInEmail = userEmail ?? user?.email ?? null;
  const signedInUserId = user?.id ?? null;
  const ownedDeviceIds = useMemo(() => devices.map((device) => device.id), [devices]);
  const confirmReady = confirmText.trim().toUpperCase() === CONFIRM_PHRASE;

  async function requestDeletion() {
    analytics.trackAccountDeletionStarted({
      signed_in: Boolean(signedInUserId),
      source: "in_app",
    });

    // Pre-submit validation surfaces via native Alert (center-screen, blocking)
    // instead of the inline status banner below — the banner was buried below
    // the action button and invisible on smaller viewports. Post-submit
    // confirmation and server errors continue to use the banner since users
    // are already looking there after tapping Start.
    if (!signedInUserId) {
      showDialog(
        "Sign in required",
        "Sign in to your AddOne account before requesting deletion. Demo mode doesn't have an account to delete.",
      );
      return;
    }

    if (!confirmReady) {
      showDialog(
        "Type DELETE to confirm",
        `Type ${CONFIRM_PHRASE} into the confirmation box above before tapping the deletion button.`,
      );
      return;
    }

    setIsSubmitting(true);
    setStatus(null);

    try {
      const result = await requestAccountDeletion({
        source: "in_app",
      });

      setRequestResult(result);
      analytics.trackAccountDeletionCompleted({
        already_open: result.alreadyOpen,
        request_status: result.status,
        source: "in_app",
      });

      // Fan out factory-reset commands for every owned device. Best-effort:
      // a failure here does not undo the deletion request — the server-side
      // finalize_stale_device_account_removals_for_user job is the safety net
      // for offline devices and for any per-device failure here.
      // Cap at 5 in-flight to avoid a thundering herd against Supabase RPC
      // when an account owns many boards.
      let resetQueued = 0;
      let resetFailed = 0;
      const RESET_CONCURRENCY = 5;
      for (let offset = 0; offset < ownedDeviceIds.length; offset += RESET_CONCURRENCY) {
        const chunk = ownedDeviceIds.slice(offset, offset + RESET_CONCURRENCY);
        await Promise.all(
          chunk.map(async (deviceId) => {
            try {
              await requestDeviceFactoryResetFromApp({
                deviceId,
                requestId: makeRequestId(),
              });
              resetQueued += 1;
            } catch {
              resetFailed += 1;
            }
          }),
        );
      }

      // User-facing copy is deliberately free of internal plumbing details
      // (factory-reset queue counts, "wiped server-side", etc.) — those were
      // logged as noise during Lane 3 testing. Keep the message focused on
      // what the user cares about: when their data is gone and how to
      // cancel. Device factory-resets are handled both client-side (queued
      // above) and server-side by the cron cascade, so users don't need
      // to know which path ran.
      const alertMessage = result.alreadyOpen
        ? "Your deletion is already scheduled. Your account and all data will be permanently removed 7 days after the original request. To cancel, contact support@justadd.one before that."
        : "Your account and all of its data will be permanently removed in 7 days. To cancel, contact support@justadd.one within that window.";

      // Keep a condensed banner record in case the user scrolls back.
      setStatus(alertMessage);

      showDialog(
        result.alreadyOpen ? "Already scheduled" : "Deletion scheduled",
        alertMessage,
        [
          {
            text: "OK",
            onPress: () => {
              // Scrub + ban happens server-side inside request_account_deletion
              // (memberships dropped, profile blanked, auth.users.banned_until
              // = now()+7d). We still sign out here so the local session + cache
              // don't keep serving the now-invalid user state. Back on
              // /sign-in the user sees the "pending deletion" banner if they
              // try the same email again.
              void signOut().finally(() => {
                router.replace("/sign-in");
              });
            },
          },
        ],
      );

      // Silent log of the internal counts for debugging, never shown to
      // the user. Retained for the offline-device observability path.
      if (ownedDeviceIds.length > 0) {
        console.log(
          `[account-deletion] factory-reset queue: queued=${resetQueued} failed=${resetFailed} of ${ownedDeviceIds.length}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "The account deletion request could not be started.";
      setStatus(message);
      showProblem("Couldn't schedule deletion", message, error);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <CommunityScreen fallbackHref="/support" title="Delete account">
      <View style={{ gap: 14 }}>
        <LegalBodyCopy>
          Your account and its data are erased 7 days after you ask. Until then you can cancel by writing to {ADDONE_SUPPORT_EMAIL}. Deleting only the app
          does not delete your account.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Your board resets to how it was when new: habit, history and colors are gone, and anyone can add it. If it is offline, it resets when it
          reconnects.
        </LegalBodyCopy>
        <LegalBodyCopy>
          We keep a few records only where the law, security, fraud prevention, accounting or a dispute requires it.
        </LegalBodyCopy>
      </View>
      <View style={{ gap: 20 }}>
        <TextField
          autoCapitalize="characters"
          autoCorrect={false}
          helper={signedInEmail ? `Signed in as ${signedInEmail}` : "You aren’t signed in."}
          label={`Type ${CONFIRM_PHRASE} to confirm`}
          onChangeText={setConfirmText}
          value={confirmText}
        />
        <Button disabled={!confirmReady} label="Delete my account" loading={isSubmitting} onPress={() => void requestDeletion()} tone="destructive" />
        {status ? <LegalBodyCopy>{status}</LegalBodyCopy> : null}
        {requestResult ? (
          <LegalBodyCopy>
            Request {requestResult.requestId}, {formatTimestamp(requestResult.requestedAt) ?? requestResult.requestedAt}
          </LegalBodyCopy>
        ) : null}
      </View>
    </CommunityScreen>
  );
}
