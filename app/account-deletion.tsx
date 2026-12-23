import { HeaderBackButton } from "@/components/app/header-back-button";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Alert, TextInput, View } from "react-native";

import { LegalActionButton, LegalBodyCopy, LegalCard, LegalPage, LegalSectionTitle } from "@/components/app/legal-page";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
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
      Alert.alert(
        "Sign in required",
        "Sign in to your AddOne account before requesting deletion. Demo mode doesn't have an account to delete.",
      );
      return;
    }

    if (!confirmReady) {
      Alert.alert(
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

      Alert.alert(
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
      Alert.alert("Couldn't schedule deletion", message);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <ScreenScrollView contentContainerStyle={{ paddingTop: process.env.EXPO_OS === "web" ? theme.layout.scrollTop : 5 }} contentMaxWidth={560} safeAreaEdges={["top", "left", "right", "bottom"]}>
      <ScreenSection style={{ gap: 18 }}>
        <HeaderBackButton fallbackHref="/support" />
        <LegalPage
          intro="Delete your AddOne account and all of its data. Tap the button and your deletion is scheduled — your account and everything tied to it is permanently removed 7 days later."
          title="Delete account"
        >
          <LegalCard>
            <LegalSectionTitle>Before you continue</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                Deleting the app does not delete your account. Use the button below if you want us to remove your account
                and connected profile data.
              </LegalBodyCopy>
              <LegalBodyCopy>
                After you tap "Start account deletion", your deletion is scheduled for 7 days later. During that window you
                can cancel by contacting {ADDONE_SUPPORT_EMAIL}.
              </LegalBodyCopy>
              <LegalBodyCopy>
                When deletion completes, AddOne removes or de-identifies the account data it no longer needs to keep. Some
                records may still be retained where needed for security, fraud prevention, accounting, dispute handling, or
                other legal obligations.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>What happens to your AddOne</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                Your AddOne board will reset to factory state and can be re-claimed by anyone. If your board is offline at
                the time of deletion, the reset will run when it reconnects.
              </LegalBodyCopy>
              <LegalBodyCopy>
                History, palette, and habit name on the board are erased on reset. Cloud-side history tied to your account
                is removed when the deletion request is completed; a few records may remain only where required for
                accounting, fraud prevention, or other legal obligations.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Start deletion</LegalSectionTitle>
            <View style={{ gap: 12 }}>
              <LegalBodyCopy>
                Type {CONFIRM_PHRASE} below to turn on the button.
              </LegalBodyCopy>
              <TextInput
                autoCapitalize="characters"
                autoCorrect={false}
                onChangeText={setConfirmText}
                placeholder={CONFIRM_PHRASE}
                placeholderTextColor={theme.colors.textMuted}
                style={{
                  backgroundColor: theme.colors.bgElevated,
                  borderColor: confirmReady ? theme.colors.statusErrorMuted : "rgba(255,255,255,0.08)",
                  borderRadius: 12,
                  borderWidth: 1,
                  color: theme.colors.textPrimary,
                  fontFamily: theme.typography.body.fontFamily,
                  fontSize: theme.typography.body.fontSize,
                  letterSpacing: 2,
                  paddingHorizontal: 14,
                  paddingVertical: 14,
                  textAlign: "center",
                }}
                value={confirmText}
              />
              <LegalActionButton
                destructive
                disabled={isSubmitting || !confirmReady}
                label="Start account deletion"
                loading={isSubmitting}
                onPress={() => void requestDeletion()}
              />
              <LegalBodyCopy>Signed-in email: {signedInEmail ?? "Not signed in"}</LegalBodyCopy>
              <LegalBodyCopy>User id: {signedInUserId ?? "Unavailable"}</LegalBodyCopy>
              {requestResult ? (
                <>
                  <LegalBodyCopy>Request id: {requestResult.requestId}</LegalBodyCopy>
                  <LegalBodyCopy>
                    Requested at: {formatTimestamp(requestResult.requestedAt) ?? requestResult.requestedAt}
                  </LegalBodyCopy>
                </>
              ) : null}
              <LegalBodyCopy>
                Your account is erased automatically 7 days after you tap the button, unless you ask{" "}
                {ADDONE_SUPPORT_EMAIL} to cancel before then.
              </LegalBodyCopy>
              {status ? <LegalBodyCopy>{status}</LegalBodyCopy> : null}
            </View>
          </LegalCard>
        </LegalPage>
      </ScreenSection>
    </ScreenScrollView>
  );
}
