// DEV ONLY. A preview of every hotspot-pairing screen without a board, for
// simulator screenshots (Docs/plans/r5-pairing-screens/). It renders
// HotspotPairingScene in the same frame onboarding uses, with view models
// built by hand from HotspotSetupView (no crypto, no network, no backend).
//
// Outside __DEV__ this route redirects to "/" and renders nothing else.
// Open it with addone://dev/pairing-preview?state=<id> (dev build) or
// exp://<host>:<port>/--/dev/pairing-preview?state=<id> (Expo Go).
// Add &clean=1 to hide the switcher strip.

import { Redirect, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { ScreenFrame } from "@/components/layout/screen-frame";
import { HotspotPairingActionBar, HotspotPairingScene } from "@/components/setup/hotspot-pairing-scene";
import { SetupBottomActionBar, SetupRouteHeader } from "@/components/setup/setup-flow";
import { theme } from "@/constants/theme";
import {
  DONT_PRESS,
  DONT_PRESS_YET,
  digitsQuestion,
  failureCopy,
  HOTSPOT_IDLE_VIEW,
  type HotspotFailureReason,
  type HotspotSetupView,
  PAIRING_COPY,
  pressInstruction,
  spokenDigits,
} from "@/lib/setup/hotspot-pairing";

const CODE = "80438";

// Mirrors HotspotSetupController.computeView (lib/setup/hotspot-pairing.ts).
function splitLines(text: string): string[] {
  if (text.startsWith(`${DONT_PRESS} `)) return [DONT_PRESS, text.slice(DONT_PRESS.length + 1)];
  return [text];
}

function spoken(lines: string[], code: string | null): string[] {
  return code ? lines.map((line) => line.split(code).join(spokenDigits(code))) : lines;
}

function simple(screen: HotspotSetupView["screen"], text: string): HotspotSetupView {
  const lines = splitLines(text);
  return { ...HOTSPOT_IDLE_VIEW, lines, screen, spokenLines: lines };
}

function failure(reason: HotspotFailureReason, interference = false): HotspotSetupView {
  const lines = splitLines(failureCopy(reason, interference));
  const canRetry = reason === "session_busy" || (!interference && reason !== "payload_invalid");
  return {
    ...HOTSPOT_IDLE_VIEW,
    canRetry,
    failureReason: reason,
    hotspotRetryAllowed: !interference,
    lines,
    recommendUsb: reason !== "payload_invalid" && reason !== "session_busy" && (!canRetry || reason === "digits_mismatch"),
    screen: "failure",
    spokenLines: lines,
  };
}

function digits(canConfirmDigits: boolean): HotspotSetupView {
  const lines = [DONT_PRESS_YET, digitsQuestion(CODE)];
  return { ...HOTSPOT_IDLE_VIEW, canConfirmDigits, code: CODE, lines, screen: "digits", spokenLines: spoken(lines, CODE) };
}

function press(mayPress: boolean): HotspotSetupView {
  const lines = mayPress ? [pressInstruction(CODE)] : splitLines(PAIRING_COPY.checking);
  return {
    ...HOTSPOT_IDLE_VIEW,
    code: CODE,
    dontPress: !mayPress,
    lines,
    mayPress,
    screen: "press",
    spokenLines: spoken(lines, CODE),
  };
}

function pathScreen(kind: "update_over_usb" | "plaintext_warning"): HotspotSetupView {
  const lines = [DONT_PRESS, kind === "update_over_usb" ? PAIRING_COPY.updateOverUsb : PAIRING_COPY.plaintextWarning];
  return { ...HOTSPOT_IDLE_VIEW, lines, recommendUsb: true, screen: kind, spokenLines: lines };
}

function refused(replacement: boolean): HotspotSetupView {
  const lines = [DONT_PRESS, replacement ? PAIRING_COPY.otherBoard : PAIRING_COPY.notYourBoard];
  return {
    ...HOTSPOT_IDLE_VIEW,
    canRetry: !replacement,
    lines,
    recommendUsb: !replacement,
    refusal: replacement ? "replacement_board" : "hardware_uid_mismatch",
    screen: "refused",
    spokenLines: lines,
  };
}

const STATES: { id: string; recovery?: boolean; view: HotspotSetupView }[] = [
  { id: "idle", view: HOTSPOT_IDLE_VIEW },
  { id: "connecting", view: simple("connecting", PAIRING_COPY.connecting) },
  { id: "digits-wait", view: digits(false) },
  { id: "digits-ready", view: digits(true) },
  { id: "press-now", view: press(true) },
  { id: "press-checking", view: press(false) },
  { id: "sending", view: simple("sending", PAIRING_COPY.sending) },
  { id: "done", view: simple("done", PAIRING_COPY.sending) },
  { id: "fail-replaced", view: failure("replaced") },
  { id: "fail-refused", view: failure("refused") },
  { id: "fail-expired", view: failure("expired") },
  { id: "fail-timeout", view: failure("timeout") },
  { id: "fail-network", view: failure("network_error") },
  { id: "fail-info-unreachable", view: failure("info_unreachable") },
  { id: "fail-silence", view: failure("silence") },
  { id: "fail-digits-mismatch", view: failure("digits_mismatch") },
  { id: "fail-needs-replug", view: failure("needs_replug") },
  { id: "fail-not-ready", view: failure("not_ready") },
  { id: "fail-busy", view: failure("busy") },
  { id: "fail-rate-limited", view: failure("rate_limited") },
  { id: "fail-session-busy", view: failure("session_busy") },
  { id: "fail-session-failed", view: failure("session_failed") },
  { id: "fail-abandoned", view: failure("abandoned") },
  { id: "fail-out-of-order", view: failure("out_of_order") },
  { id: "fail-interference", view: failure("timeout", true) },
  { id: "fail-payload-invalid", view: failure("payload_invalid") },
  { id: "update-over-usb", view: pathScreen("update_over_usb") },
  { id: "plaintext-warning", view: pathScreen("plaintext_warning") },
  { id: "refused-not-your-board", view: refused(false) },
  { id: "refused-replacement", recovery: true, view: refused(true) },
];

const noop = () => undefined;

function StripButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityLabel={label} accessibilityRole="button" hitSlop={8} onPress={onPress} style={{ padding: 6 }}>
      <Text style={{ ...theme.typography.label, color: theme.colors.textPrimary }}>{label === "Previous" ? "‹ Prev" : "Next ›"}</Text>
    </Pressable>
  );
}

function PairingPreview() {
  const params = useLocalSearchParams<{ clean?: string; state?: string }>();
  const initial = Math.max(0, STATES.findIndex((entry) => entry.id === params.state));
  const [index, setIndex] = useState(initial);
  // A new deep link to the mounted route moves the switcher too.
  useEffect(() => setIndex(initial), [initial]);
  const current = STATES[index];
  const clean = params.clean === "1";
  const step = (delta: number) => setIndex((value) => (value + delta + STATES.length) % STATES.length);
  const actions = { back: noop, confirmDigitsMatch: noop, continuePlaintext: noop, digitsDoNotMatch: noop, tryAgain: noop };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bgBase }}>
      <StatusBar style="light" />
      <ScreenFrame
        bottomOverlay={
          <SetupBottomActionBar>
            <HotspotPairingActionBar
              actions={current.recovery ? { ...actions, setUpAsNewBoard: noop } : actions}
              view={current.view}
            />
          </SetupBottomActionBar>
        }
        contentContainerStyle={{ flexGrow: 1 }}
        contentMaxWidth={theme.layout.narrowContentWidth}
        header={
          <View style={{ gap: 8 }}>
            {clean ? null : (
              <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
                <StripButton label="Previous" onPress={() => step(-1)} />
                <Text style={{ ...theme.typography.label, color: theme.colors.textTertiary }}>
                  {`DEV ${index + 1}/${STATES.length} ${current.id}`}
                </Text>
                <StripButton label="Next" onPress={() => step(1)} />
              </View>
            )}
            <SetupRouteHeader onClose={noop} step={2} totalSteps={4} />
          </View>
        }
        scroll
      >
        <View style={{ gap: 6 }}>
          <HotspotPairingScene key={current.id} view={current.view} />
        </View>
      </ScreenFrame>
    </View>
  );
}

export default function PairingPreviewRoute() {
  if (!__DEV__) return <Redirect href="/" />;
  return <PairingPreview />;
}
