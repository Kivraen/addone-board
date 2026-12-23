// The paired hotspot screens (Docs/plans/r5-browser-setup-design.md 3.2, 3.4):
// the digits, the press step, every failure, the USB update, the old-firmware
// warning and the refusal. Content only; the copy comes from the view model
// (lib/setup/hotspot-pairing.ts), so what the screen says is what the tests check.
//
// Accessibility: the digits are read one by one ("1 2 3 4 5"). Focus moves
// to the first instruction only when the screen changes; a change within a
// screen (the press step flipping between "Now press" and "Checking") and
// "They match" becoming available are announced politely instead. Nothing
// depends on colour: the "Don't press" lines carry a hand icon and their words.
// Text scales with the system size up to a cap that keeps 5 digits on a
// 320 pt wide screen.

import { Ionicons } from "@expo/vector-icons";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, findNodeHandle, Linking, Platform, Text, View } from "react-native";

import {
  SetupActionButton as ActionButton,
  SetupStageLayout,
  SetupStageScene,
  SetupStepHeader as StepHeader,
} from "@/components/setup/setup-flow";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { DONT_PRESS, DONT_PRESS_YET, type HotspotSetupView, USB_SETUP_URL } from "@/lib/setup/hotspot-pairing";

export interface HotspotPairingActions {
  back: () => void;
  confirmDigitsMatch: () => void;
  continuePlaintext: () => void;
  digitsDoNotMatch: () => void;
  // Wi-Fi recovery only: hand a replacement board over to onboarding.
  setUpAsNewBoard?: () => void;
  tryAgain: () => void;
}

const DIGIT_MAX_FONT_SCALE = 1.4;
const TEXT_MAX_FONT_SCALE = 2;

// Polite: queued behind what the screen reader is saying (iOS); Android reads it in turn.
function announce(message: string) {
  if (Platform.OS === "ios") {
    AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
  } else {
    AccessibilityInfo.announceForAccessibility(message);
  }
}

function titleFor(view: HotspotSetupView): string {
  switch (view.screen) {
    case "digits":
      return "Check the digits";
    case "press":
      return view.mayPress ? "Press the button" : "Checking the board";
    case "sending":
    case "done":
      return "Sending Wi‑Fi";
    case "failure":
      if (view.failureReason === "payload_invalid") return "Check Wi‑Fi details";
      return view.recommendUsb && !view.canRetry ? "Use USB" : "Pairing stopped";
    case "update_over_usb":
      return "Update the board";
    case "plaintext_warning":
      return "Old firmware";
    case "refused":
      return view.refusal === "replacement_board" ? "A different board" : "Not your board?";
    default:
      return "Connecting";
  }
}

function openUsbSetup() {
  void Linking.openURL(USB_SETUP_URL).catch(() => undefined);
}

function DigitRow({ code, spoken }: { code: string; spoken: string }) {
  return (
    <View
      accessible
      accessibilityLabel={`Code on the phone: ${spoken}`}
      accessibilityRole="text"
      style={{ alignSelf: "stretch", flexDirection: "row", gap: theme.spacing[8], justifyContent: "center" }}
    >
      {code.split("").map((digit, index) => (
        <View
          importantForAccessibility="no-hide-descendants"
          key={`${index}-${digit}`}
          style={{
            alignItems: "center",
            aspectRatio: 0.8,
            backgroundColor: withAlpha(theme.colors.textPrimary, 0.05),
            borderColor: withAlpha(theme.colors.textPrimary, 0.12),
            borderCurve: "continuous",
            borderRadius: theme.radius.card,
            borderWidth: 1,
            flex: 1,
            justifyContent: "center",
            maxWidth: 56,
          }}
        >
          <Text
            adjustsFontSizeToFit
            maxFontSizeMultiplier={DIGIT_MAX_FONT_SCALE}
            numberOfLines={1}
            style={{
              ...theme.typography.display,
              color: theme.colors.textPrimary,
              fontVariant: ["tabular-nums"],
            }}
          >
            {digit}
          </Text>
        </View>
      ))}
    </View>
  );
}

function InstructionLine({
  focusRef,
  isCaution,
  isStrong = false,
  spoken,
  text,
}: {
  focusRef?: React.RefObject<Text | null>;
  isCaution: boolean;
  // The one thing to do right now reads as brightly as a caution.
  isStrong?: boolean;
  spoken: string;
  text: string;
}) {
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: theme.spacing[8], justifyContent: "center" }}>
      {isCaution ? (
        <Ionicons
          accessibilityElementsHidden
          color={theme.colors.textPrimary}
          importantForAccessibility="no"
          name="hand-left-outline"
          size={theme.typography.body.lineHeight}
        />
      ) : null}
      <Text
        accessibilityLabel={spoken}
        accessibilityRole={focusRef ? "header" : "text"}
        maxFontSizeMultiplier={TEXT_MAX_FONT_SCALE}
        ref={focusRef}
        style={{
          ...theme.typography.body,
          color: isCaution || isStrong ? theme.colors.textPrimary : theme.colors.textSecondary,
          flexShrink: 1,
          textAlign: "center",
        }}
      >
        {text}
      </Text>
    </View>
  );
}

export function HotspotPairingScene({ disableEnter = false, view }: { disableEnter?: boolean; view: HotspotSetupView }) {
  const firstLineRef = useRef<Text | null>(null);
  const spokenText = view.spokenLines.join(" ");
  const lastScreenRef = useRef(view.screen);
  const lastSpokenRef = useRef(spokenText);
  const lastCanConfirmRef = useRef(view.canConfirmDigits);

  // A new screen: focus its first instruction (once).
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      const node = firstLineRef.current ? findNodeHandle(firstLineRef.current) : null;
      if (node) {
        AccessibilityInfo.setAccessibilityFocus(node);
      }
    }, 120);
    return () => clearTimeout(timeoutId);
  }, [view.screen]);

  // The same screen with new words (press <-> checking): announce, keep focus.
  useEffect(() => {
    const sameScreen = lastScreenRef.current === view.screen;
    const changed = lastSpokenRef.current !== spokenText;
    lastScreenRef.current = view.screen;
    lastSpokenRef.current = spokenText;
    if (sameScreen && changed && spokenText) announce(spokenText);
  }, [spokenText, view.screen]);

  // "They match" became available.
  useEffect(() => {
    if (view.canConfirmDigits && !lastCanConfirmRef.current) announce("They match is now available.");
    lastCanConfirmRef.current = view.canConfirmDigits;
  }, [view.canConfirmDigits]);

  return (
    <SetupStageScene disableEnter={disableEnter} sceneKey={`hotspot_${view.screen}`}>
      <SetupStageLayout>
        <StepHeader hideTitle title={titleFor(view)} />
        <View style={{ gap: 22 }}>
          {view.code && (view.screen === "digits" || view.screen === "press") ? (
            <DigitRow code={view.code} spoken={view.code.split("").join(" ")} />
          ) : null}
          <View style={{ gap: 12 }}>
            {view.lines.map((line, index) => (
              <InstructionLine
                focusRef={index === 0 ? firstLineRef : undefined}
                isCaution={line === DONT_PRESS || line === DONT_PRESS_YET}
                isStrong={view.screen === "press" && view.mayPress}
                key={`${index}-${line}`}
                spoken={view.spokenLines[index] ?? line}
                text={line}
              />
            ))}
          </View>
        </View>
      </SetupStageLayout>
    </SetupStageScene>
  );
}

// The bottom-bar actions for the current hotspot screen.
export function HotspotPairingActionBar({ actions, view }: { actions: HotspotPairingActions; view: HotspotSetupView }) {
  const usbButton = (secondary: boolean) => (
    <ActionButton
      accessibilityHint="Opens app.justadd.one/setup in the browser"
      label="Set up over USB"
      onPress={openUsbSetup}
      secondary={secondary}
    />
  );

  switch (view.screen) {
    case "digits":
      return (
        <View style={{ gap: 12 }}>
          <ActionButton
            accessibilityHint={view.canConfirmDigits ? undefined : "Available in a moment"}
            disabled={!view.canConfirmDigits}
            label="They match"
            onPress={actions.confirmDigitsMatch}
          />
          <ActionButton label="They don't match" onPress={actions.digitsDoNotMatch} secondary />
        </View>
      );
    case "press":
      return (
        <View style={{ gap: 12 }}>
          <ActionButton label="They don't match" onPress={actions.digitsDoNotMatch} secondary />
          <ActionButton label="Cancel" onPress={actions.back} secondary />
        </View>
      );
    case "failure":
      // Nothing to retry and USB would not help (the Wi-Fi details need fixing): Back is the way on.
      if (!view.canRetry && !view.recommendUsb) {
        return <ActionButton label="Back" onPress={actions.back} />;
      }
      return (
        <View style={{ gap: 12 }}>
          {view.canRetry ? <ActionButton label="Try again" onPress={actions.tryAgain} /> : usbButton(false)}
          {view.canRetry && view.recommendUsb ? usbButton(true) : null}
          <ActionButton label="Back" onPress={actions.back} secondary />
        </View>
      );
    case "update_over_usb":
      return (
        <View style={{ gap: 12 }}>
          {usbButton(false)}
          <ActionButton label="Back" onPress={actions.back} secondary />
        </View>
      );
    case "plaintext_warning":
      return (
        <View style={{ gap: 12 }}>
          <ActionButton label="Continue" onPress={actions.continuePlaintext} />
          {usbButton(true)}
          <ActionButton label="Back" onPress={actions.back} secondary />
        </View>
      );
    case "refused":
      return (
        <View style={{ gap: 12 }}>
          {view.refusal === "replacement_board" && actions.setUpAsNewBoard ? (
            <ActionButton label="Set up as a new board" onPress={actions.setUpAsNewBoard} />
          ) : null}
          {view.canRetry ? <ActionButton label="Try again" onPress={actions.tryAgain} /> : null}
          {view.recommendUsb ? usbButton(true) : null}
          <ActionButton label="Back" onPress={actions.back} secondary />
        </View>
      );
    case "sending":
    case "done":
      return <ActionButton disabled label="Sending…" onPress={() => undefined} />;
    default:
      return <ActionButton disabled label="Connecting…" onPress={() => undefined} />;
  }
}
