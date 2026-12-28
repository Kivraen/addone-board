import { type Href, Redirect, Stack, useRouter } from "expo-router";
import { type PropsWithChildren, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  Keyboard,
  Linking,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View, type ViewInstance, type ScrollViewInstance, type TextInputInstance } from "react-native";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { LegalConsentRow } from "@/components/app/legal-consent-row";
import { AddOneLogoWordmark } from "@/components/branding/addone-logo";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { ADDONE_LEARN_MORE_URL, ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { announce } from "@/lib/announce";
import { plainAuthError, plainProblem } from "@/lib/device-command-messages";
import { showDialog } from "@/lib/dialog";
import { getReturnPath } from "@/lib/return-path";
import { codesComeAgainAt } from "@/lib/sign-in-codes";
import { isEmailPendingDeletion } from "@/lib/supabase/addone-repository";

const IS_IOS = process.env.EXPO_OS === "ios";
// In a browser a tap on a field also counts as a press on what is around it, so putting
// the keyboard away from there would close it again the moment it opens.
const FormArea = process.env.EXPO_OS === "web" ? View : Pressable;
const formAreaProps = process.env.EXPO_OS === "web" ? {} : { accessible: false, onPress: Keyboard.dismiss };
// An iPhone's browser gives a field the focus without opening the keyboard unless a finger did it,
// and the field then looks ready but takes nothing. On touch screens the tap does it.
const FOCUS_FIRST_FIELD = process.env.EXPO_OS !== "web" || (typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches);
const STEP_MS = 260;
const OTP_RESEND_COOLDOWN_SECONDS = 60;
const OTP_CODE_LENGTH = 6;
const OTP_PLACEHOLDER = "123456";
const REVIEW_PREVIEW_LONG_PRESS_MS = 1200;
// Reviewer convenience: this email skips OTP and enters demo preview.
// Documented in App Store reviewer notes alongside the universal-link URL.
const REVIEWER_PREVIEW_EMAIL = "appreview@justadd.one";
const IOS_APP_RETURN_SCROLL_RESTORE_DELAY_MS = 160;

const ACCEPTANCE_PROBLEM = "Your agreement to the terms couldn’t be saved. Try again.";

function formatOtpRequestError(error: string) {
  const normalized = error.toLowerCase();

  // The limit for everybody together, not this person's own tries, so a minute doesn't help.
  if (normalized.includes("email rate limit exceeded")) {
    return "Many people are signing in right now. Try again in an hour.";
  }

  const again = codesComeAgainAt(error);
  if (again) {
    return `All sign-in codes for today are used up. Try again after ${again}.`;
  }

  // The mail service took no more mails.
  if (/error sending .*(email|mail|otp)/.test(normalized)) {
    return "The code email couldn’t be sent. Try again in an hour or two.";
  }

  if (normalized.includes("rate limit")) {
    return "Too many attempts right now. Wait a minute, then try again.";
  }

  if (normalized.includes("invalid email") || normalized.includes("validate email") || normalized.includes("invalid format")) {
    return "Enter a valid email address.";
  }

  return plainAuthError(error, "The code couldn’t be sent. Try again in a minute.");
}

function formatOtpVerificationError(error: string) {
  const normalized = error.toLowerCase();

  // The code may have reached the server, and it works only once.
  if (normalized.startsWith("timed out")) {
    return "AddOne didn’t answer. Try again, or request a new code if this one no longer works.";
  }

  // The server gives one answer for a wrong code and an old one.
  if (normalized.includes("expired") || normalized.includes("invalid")) {
    return "That code is wrong or too old. Check the newest email, or request a new code.";
  }

  return plainAuthError(error, "That didn’t work. Try again, or request a new code.");
}

/** A problem takes the place of the line under the title: always in sight, and nothing moves. */
function StepHeading({ body, error, title }: { body: string; error: string | null; title: string }) {
  return (
    <View style={{ alignItems: "center", gap: 8 }}>
      <Text
        accessibilityRole="header"
        style={{ color: theme.colors.textPrimary, fontSize: 32, lineHeight: 38, fontWeight: "600", letterSpacing: -1.1, textAlign: "center" }}
      >
        {title}
      </Text>
      {/* Two lines in both steps, so the fields are at the same height. */}
      <Text
        accessibilityLiveRegion="polite"
        role={error ? "alert" : undefined}
        selectable
        style={{ minHeight: 46, color: error ? theme.colors.statusErrorMuted : theme.colors.textSecondary, fontSize: 16, lineHeight: 23, letterSpacing: -0.2, textAlign: "center" }}
      >
        {error ?? body}
      </Text>
    </View>
  );
}

/** In a browser without moving the page to it: the fields are in sight already. */
function focusField(field: TextInputInstance | null) {
  if (process.env.EXPO_OS === "web") (field as unknown as HTMLElement | null)?.focus({ preventScroll: true });
  else field?.focus();
}

function QuietLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="link" onPress={onPress} style={({ pressed }) => ({ minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ color: theme.colors.textSecondary, fontSize: 14, lineHeight: 20, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

function showDeletionNotice() {
  showDialog("This account is being deleted", `You can’t sign in to it any more. To keep it, empty as it is now, email ${ADDONE_SUPPORT_EMAIL} before the 7 days are over.`);
}

/** A browser counts an open keyboard off the window's height; the form must not move because of it. */
function useHeightWithoutKeyboard() {
  const { height, width } = useWindowDimensions();
  const [full, setFull] = useState({ height, width });
  if (width !== full.width || height > full.height) {
    setFull({ height, width });
    return height;
  }
  return full.height;
}

function setReachable(step: ViewInstance | null, reachable: boolean) {
  if (process.env.EXPO_OS === "web" && step) (step as unknown as HTMLElement).inert = !reachable;
}

/** One of the two steps: slides a little and fades as the other takes its place. */
function Step({ active, children, from, gap, ref }: PropsWithChildren<{ active: boolean; from: -1 | 1; gap: number; ref: RefObject<ViewInstance | null> }>) {
  const reduced = useReducedMotion();
  const shown = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    shown.value = withTiming(active ? 1 : 0, { duration: reduced ? 0 : STEP_MS, easing: Easing.out(Easing.cubic) });
  }, [active, reduced, shown]);
  // In a browser the step that is out of sight can't be reached with the Tab key either.
  useLayoutEffect(() => setReachable(ref.current, active), [active, ref]);
  const style = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateX: (1 - shown.value) * 28 * from }] }));
  return (
    <Animated.View
      accessibilityElementsHidden={!active}
      aria-hidden={!active}
      ref={ref}
      importantForAccessibility={active ? "auto" : "no-hide-descendants"}
      pointerEvents={active ? "auto" : "none"}
      style={[{ gap }, from === 1 ? { position: "absolute", top: 0, left: 0, right: 0 } : null, style]}
    >
      {children}
    </Animated.View>
  );
}

export default function SignInScreen() {
  const router = useRouter();
  const {
    acceptCurrentLegalDocuments,
    enterReviewerPreview,
    isSendingOtp,
    isVerifyingOtp,
    mode,
    pendingEmail,
    sendEmailOtp,
    signOut,
    status,
    verifyEmailOtp,
  } = useAuth();
  const [email, setEmail] = useState(pendingEmail ?? "");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [hasAcceptedLegal, setHasAcceptedLegal] = useState(false);
  const [isFinalizingLegalAcceptance, setIsFinalizingLegalAcceptance] = useState(false);
  const [step, setStep] = useState<"email" | "otp">("email");
  const [resendCooldown, setResendCooldown] = useState(0);
  const windowHeight = useHeightWithoutKeyboard();
  const emailRef = useRef<TextInputInstance | null>(null);
  const codeRef = useRef<TextInputInstance | null>(null);
  const triedCodeRef = useRef("");
  const lastCodeRef = useRef<{ email: string; sentAt: number } | null>(null);
  const emailStepRef = useRef<ViewInstance | null>(null);
  const codeStepRef = useRef<ViewInstance | null>(null);
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const lastScrollOffsetYRef = useRef(0);
  const returnPathRef = useRef<string | null>(null);
  const lastAppStateRef = useRef(AppState.currentState);
  const restoreScrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // An iPhone doesn't read out texts that change by themselves; browsers and Android do (StepHeading).
  useEffect(() => {
    if (IS_IOS && error) announce(error);
  }, [error]);

  // Controlled mount reveal. `entering={FadeIn}` via Reanimated's gesture
  // API was tangling with the root Stack's fade animation — children kept
  // appearing before the parent opacity animation caught up, which the
  // user saw as "email field first, then everything else renders." This
  // is the same pattern explicitly and deterministically: start at 0,
  // wait 50ms for the stack transition to settle, then fade the wrapper
  // (all children share its opacity). The wrapper carries a solid
  // bgBase so nothing below leaks through during the 0 → 1 window.
  const contentOpacity = useSharedValue(0);
  useEffect(() => {
    contentOpacity.value = withDelay(50, withTiming(1, { duration: 260 }));
  }, [contentOpacity]);
  const contentRevealStyle = useAnimatedStyle(() => ({ opacity: contentOpacity.value }));

  const normalizedCode = useMemo(() => code.replace(/\s+/g, ""), [code]);
  const isOtpStep = step === "otp";
  const isResendBlocked = resendCooldown > 0;
  const trimmedEmail = email.trim().toLowerCase();
  // A phone's browser keeps a strip above its keyboard, about 30 px, where a tap never reaches the page.
  const isTight = process.env.EXPO_OS === "web" && !FOCUS_FIRST_FIELD && windowHeight < 900;
  // Near the top, so the whole form fits above the keyboard and stays still when it opens.
  const spaceAbove = process.env.EXPO_OS === "web" && windowHeight < 760 ? (isTight ? 0 : 6) : isTight ? 20 : Math.round(Math.max(16, Math.min(64, (windowHeight - 560) * 0.16)));
  // A small phone's browser: without the logo the field and its button stay above the keyboard.
  const isShort = windowHeight < (isTight ? 680 : 600);
  useEffect(() => {
    if (resendCooldown <= 0) {
      return;
    }

    const timer = setInterval(() => {
      setResendCooldown((current) => {
        if (current <= 1) {
          clearInterval(timer);
          return 0;
        }

        return current - 1;
      });
    }, 1000);

    return () => {
      clearInterval(timer);
    };
  }, [resendCooldown]);

  useEffect(() => {
    if (!IS_IOS) {
      return;
    }

    const subscription = AppState.addEventListener("change", (nextAppState) => {
      const previousAppState = lastAppStateRef.current;
      lastAppStateRef.current = nextAppState;

      if (!/inactive|background/.test(previousAppState ?? "") || nextAppState !== "active") {
        return;
      }

      if (restoreScrollTimeoutRef.current) {
        clearTimeout(restoreScrollTimeoutRef.current);
      }

      restoreScrollTimeoutRef.current = setTimeout(() => {
        scrollRef.current?.scrollTo({ y: Math.max(lastScrollOffsetYRef.current, 0), animated: false });
      }, IOS_APP_RETURN_SCROLL_RESTORE_DELAY_MS);
    });

    return () => {
      subscription.remove();
      if (restoreScrollTimeoutRef.current) {
        clearTimeout(restoreScrollTimeoutRef.current);
      }
    };
  }, []);

  async function handleSendOtp() {
    const nextEmail = email.trim().toLowerCase();
    if (!nextEmail || isSendingOtp || isResendBlocked) {
      return;
    }
    if (!hasAcceptedLegal) {
      setError("Agree to the terms first: tap the circle below.");
      return;
    }

    setError(null);

    // Reviewer-only short-circuit: typing the documented appreview email
    // skips Supabase OTP entirely and enters the demo-mode preview that the
    // App Store reviewer can navigate without an email round-trip. Confirm
    // first so a typo doesn't trap a real user in demo mode.
    if (nextEmail === REVIEWER_PREVIEW_EMAIL) {
      Keyboard.dismiss();
      showDialog(
        "Open the sample board?",
        "It needs no account, and nothing in it is saved.",
        [
          { style: "cancel", text: "Cancel" },
          {
            text: "Open",
            onPress: openSample,
          },
        ],
      );
      return;
    }

    // The keyboard goes to the code field now and not when the code is sent: a phone's
    // browser only opens it, or leaves it open, while a tap is being handled.
    setReachable(codeStepRef.current, true);
    focusField(codeRef.current);
    const backToEmail = (message: string) => {
      setError(message);
      if (!isOtpStep) focusField(emailRef.current);
    };

    // Back from "Change email" with the same address: the server sends no second code this soon,
    // and the one just sent still works.
    const lastCode = lastCodeRef.current;
    const secondsLeft = lastCode ? OTP_RESEND_COOLDOWN_SECONDS - Math.floor((Date.now() - lastCode.sentAt) / 1000) : 0;
    if (!isOtpStep && lastCode?.email === nextEmail && secondsLeft > 0) {
      openCodeStep(nextEmail, secondsLeft);
      return;
    }

    // Short-circuit pending-deletion accounts before Supabase sends an OTP
    // the user can never redeem. banned_until would cause verify to fail
    // with a generic "invalid code", which is misleading.
    const deletionStatus = await isEmailPendingDeletion(nextEmail);
    if (deletionStatus.pending) {
      Keyboard.dismiss();
      showDeletionNotice();
      return;
    }

    const nextError = await sendEmailOtp(nextEmail);
    if (nextError) {
      backToEmail(formatOtpRequestError(nextError));
      return;
    }

    lastCodeRef.current = { email: nextEmail, sentAt: Date.now() };
    openCodeStep(nextEmail, OTP_RESEND_COOLDOWN_SECONDS);
  }

  function openCodeStep(nextEmail: string, cooldown: number) {
    setEmail(nextEmail);
    setStep("otp");
    setCode("");
    triedCodeRef.current = "";
    setResendCooldown(cooldown);
  }

  async function handleVerifyOtp() {
    const nextEmail = email.trim().toLowerCase();
    if (!nextEmail || normalizedCode.length < OTP_CODE_LENGTH || isVerifyingOtp || isFinalizingLegalAcceptance) {
      return;
    }

    setError(null);
    setIsFinalizingLegalAcceptance(true);

    try {
      const nextError = await verifyEmailOtp({
        email: nextEmail,
        token: normalizedCode,
      });

      if (nextError) {
        // Supabase returns a generic "invalid code" when banned_until is set
        // and the user pasted an old OTP from before deletion. Surface the
        // real reason so they know to email support instead of retrying.
        const deletionStatus = await isEmailPendingDeletion(nextEmail);
        if (deletionStatus.pending) {
          showDeletionNotice();
          return;
        }
        setError(formatOtpVerificationError(nextError));
        return;
      }

      // The code is used up now, so a problem here must not sign out: the terms page asks again.
      // The message is for an account that is gone, which has no session any more.
      const acceptanceError = await acceptCurrentLegalDocuments("sign_in");
      if (acceptanceError) {
        setError(plainAuthError(acceptanceError, ACCEPTANCE_PROBLEM));
        return;
      }
    } catch (error) {
      setError(plainProblem(error, ACCEPTANCE_PROBLEM));
    } finally {
      setIsFinalizingLegalAcceptance(false);
    }
  }

  // A full code needs no button, also when the phone fills it in. Once for each code.
  useEffect(() => {
    if (!isOtpStep || normalizedCode.length < OTP_CODE_LENGTH || triedCodeRef.current === normalizedCode) return;
    triedCodeRef.current = normalizedCode;
    void handleVerifyOtp();
  }, [isOtpStep, normalizedCode]);

  // Sample boards and people that live in the app: no account, no server, nothing is saved.
  function openSample() {
    Keyboard.dismiss();
    void enterReviewerPreview().then(() => router.replace("/"));
  }

  function handleOpenReviewPreview() {
    router.push("/review-preview");
  }

  if (mode === "demo" || (status === "signedIn" && !isFinalizingLegalAcceptance)) {
    // Kept: this screen renders again after the arrival cleared the path.
    returnPathRef.current ??= getReturnPath();
    return <Redirect href={returnPathRef.current as Href} />;
  }

  return (
    <>
      <Stack.Screen
        options={{
          headerLargeTitle: false,
          headerShadowVisible: false,
          headerStyle: { backgroundColor: theme.colors.bgBase },
          headerTintColor: theme.colors.textPrimary,
          headerTitle: isOtpStep ? "Code" : "Sign in",
          headerTitleStyle: {
            color: theme.colors.textPrimary,
            fontFamily: theme.typography.title.fontFamily,
            fontWeight: "600",
            fontSize: theme.typography.title.fontSize,
          },
        }}
      />

      <ScreenScrollView
        ref={scrollRef}
        automaticallyAdjustKeyboardInsets={false}
        safeAreaEdges={["top", "bottom", "left", "right"]}
        bottomInset={theme.layout.scrollBottom}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ flexGrow: 1 }}
        onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
          lastScrollOffsetYRef.current = event.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
      >
        {/* Not an accessibility element itself, or VoiceOver reads the whole page as one block. */}
        <FormArea {...formAreaProps} style={{ flex: 1 }}>
          <Animated.View style={[{ flex: 1 }, contentRevealStyle]}>
            <View style={{ flex: 1, width: "100%", maxWidth: theme.layout.narrowContentWidth, alignSelf: "center" }}>
              <View style={{ height: isShort ? 0 : spaceAbove }} />
              <Pressable
                accessible={false}
                delayLongPress={REVIEW_PREVIEW_LONG_PRESS_MS}
                disabled={isOtpStep}
                hitSlop={16}
                onLongPress={handleOpenReviewPreview}
                style={{ height: isShort ? 0 : isTight ? 34 : 44, overflow: "hidden", alignItems: "center" }}
              >
                <AddOneLogoWordmark color="#FFFFFF" opacity={0.92} width={150} />
              </Pressable>
              <View style={{ height: isShort ? 0 : isTight ? Math.max(6, spaceAbove) : spaceAbove }} />

              {/* Both steps are always there, one over the other, so nothing around them moves. */}
              <View>
                <Step active={!isOtpStep} from={-1} gap={isTight ? 12 : 20} ref={emailStepRef}>
                  <StepHeading error={isOtpStep ? null : error} body={"We email you a code, no password.\nNew here? It makes your account."} title="Sign in to AddOne" />
                  <View style={{ gap: isTight ? 12 : 18 }}>
                    <TextField
                      accessibilityLabel="Email"
                      autoCapitalize="none"
                      autoComplete="email"
                      autoCorrect={false}
                      autoFocus={FOCUS_FIRST_FIELD}
                      inputMode="email"
                      keyboardType="email-address"
                      label=""
                      onChangeText={(value) => {
                        setEmail(value);
                        setError(null);
                      }}
                      onSubmitEditing={() => void handleSendOtp()}
                      placeholder="Email"
                      ref={emailRef}
                      returnKeyType="send"
                      blurOnSubmit={false}
                      value={email}
                    />
                    <LegalConsentRow
                      accepted={hasAcceptedLegal}
                      disabled={isSendingOtp}
                      onOpenPrivacy={() => router.push("/privacy")}
                      onOpenTerms={() => router.push("/terms")}
                      onToggle={() => {
                        setHasAcceptedLegal((current) => !current);
                        setError(null);
                      }}
                    />
                    <Button
                      disabled={!trimmedEmail || isResendBlocked}
                      label="Send code"
                      loading={isSendingOtp}
                      onPress={() => void handleSendOtp()}
                    />
                    <Pressable
                      accessibilityRole="button"
                      onPress={openSample}
                      style={({ pressed }) => ({ minHeight: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
                    >
                      <Text style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, letterSpacing: -0.15 }}>Look around with a sample board</Text>
                    </Pressable>
                    <View style={{ alignItems: "center", gap: 4 }}>
                      <Text style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 20, textAlign: "center" }}>
                        AddOne tracks a habit, one light for each day, on a board you build yourself.
                      </Text>
                      <View style={{ flexDirection: "row", gap: 28 }}>
                        <QuietLink label="justadd.one" onPress={() => void Linking.openURL(ADDONE_LEARN_MORE_URL).catch(() => undefined)} />
                        <QuietLink label="Help" onPress={() => router.push("/support")} />
                      </View>
                    </View>
                  </View>
                </Step>

                <Step active={isOtpStep} from={1} gap={isTight ? 12 : 20} ref={codeStepRef}>
                  <StepHeading error={isOtpStep ? error : null} body={`Enter the ${OTP_CODE_LENGTH}-digit code sent to\n${trimmedEmail}`} title="Check your email" />
                  <View style={{ gap: isTight ? 12 : 18 }}>
                    <TextField
                      accessibilityLabel={`${OTP_CODE_LENGTH}-digit code`}
                      autoCapitalize="none"
                      autoComplete="one-time-code"
                      autoCorrect={false}
                      inputAccessoryViewButtonLabel=""
                      inputMode="numeric"
                      keyboardType={IS_IOS ? "number-pad" : "numeric"}
                      label=""
                      // A browser cuts pasted text to this length before the digits are picked out of it.
                      maxLength={process.env.EXPO_OS === "web" ? undefined : OTP_CODE_LENGTH}
                      onChangeText={(value) => {
                        setCode(value.replace(/\D+/g, "").slice(0, OTP_CODE_LENGTH));
                        setError(null);
                      }}
                      onSubmitEditing={() => void handleVerifyOtp()}
                      placeholder={OTP_PLACEHOLDER}
                      ref={codeRef}
                      style={{ fontSize: 24, fontWeight: "600", fontVariant: ["tabular-nums"], letterSpacing: 5, textAlign: "center" }}
                      blurOnSubmit={false}
                      textContentType="oneTimeCode"
                      value={code}
                    />
                    <Button
                      disabled={normalizedCode.length < OTP_CODE_LENGTH}
                      label="Continue"
                      loading={isVerifyingOtp || isFinalizingLegalAcceptance}
                      onPress={() => void handleVerifyOtp()}
                    />
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      <View style={{ flex: 1 }}>
                        <Button
                          label="Change email"
                          onPress={() => {
                            setReachable(emailStepRef.current, true);
                            focusField(emailRef.current);
                            setStep("email");
                            setCode("");
                            setError(null);
                            setResendCooldown(0);
                          }}
                          tone="secondary"
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Button
                          disabled={isVerifyingOtp || isResendBlocked}
                          label={isResendBlocked ? `Again in ${resendCooldown}s` : "Send again"}
                          loading={isSendingOtp && isOtpStep}
                          onPress={() => void handleSendOtp()}
                          tone="secondary"
                        />
                      </View>
                    </View>
                  </View>
                </Step>
              </View>
            </View>
          </Animated.View>
        </FormArea>
      </ScreenScrollView>
    </>
  );
}
