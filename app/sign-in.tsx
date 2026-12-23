import { type Href, Redirect, Stack, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Keyboard,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";

import Animated, { useAnimatedStyle, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { LegalConsentRow } from "@/components/app/legal-consent-row";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { AddOneLogoWordmark } from "@/components/branding/addone-logo";
import { GlassCard } from "@/components/ui/glass-card";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { getReturnPath } from "@/lib/return-path";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { withAlpha } from "@/lib/color";
import { isEmailPendingDeletion } from "@/lib/supabase/addone-repository";

const IS_IOS = process.env.EXPO_OS === "ios";
// In a browser a tap on a field also counts as a press on what is around it, so putting
// the keyboard away from there would close it again the moment it opens.
const FormArea = process.env.EXPO_OS === "web" ? View : Pressable;
const formAreaProps = process.env.EXPO_OS === "web" ? {} : { accessible: false, onPress: Keyboard.dismiss };
// An iPhone's browser gives a field the focus without opening the keyboard unless a finger did it,
// and the field then looks ready but takes nothing. On touch screens the tap does it.
const FOCUS_FIRST_FIELD = process.env.EXPO_OS !== "web" || (typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches);
const OTP_RESEND_COOLDOWN_SECONDS = 60;
const OTP_CODE_LENGTH = 6;
const OTP_PLACEHOLDER = "123456";
const REVIEW_PREVIEW_LONG_PRESS_MS = 1200;
// Reviewer convenience: this email skips OTP and enters demo preview.
// Documented in App Store reviewer notes alongside the universal-link URL.
const REVIEWER_PREVIEW_EMAIL = "appreview@justadd.one";
const IOS_APP_RETURN_SCROLL_RESTORE_DELAY_MS = 160;

function SectionCopy({ children, tone = "secondary", textAlign = "left" }: { children: string; tone?: "primary" | "secondary" | "error"; textAlign?: "left" | "center" }) {
  const color =
    tone === "primary"
      ? theme.colors.textPrimary
      : tone === "error"
        ? theme.colors.statusErrorMuted
        : theme.colors.textSecondary;

  return (
    <Text
      selectable
      style={{
        color,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: theme.typography.body.fontSize,
        lineHeight: theme.typography.body.lineHeight,
        textAlign,
      }}
    >
      {children}
    </Text>
  );
}

function InlineTextAction({
  disabled,
  label,
  onPress,
}: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{
        alignItems: "center",
        flex: 1,
        justifyContent: "center",
        minHeight: 40,
        opacity: disabled ? 0.48 : 1,
        paddingHorizontal: 8,
      }}
    >
      <Text
        style={{
          color: theme.colors.textSecondary,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: 15,
          lineHeight: 20,
          textDecorationLine: "underline",
          textDecorationColor: withAlpha(theme.colors.textSecondary, disabled ? 0.38 : 0.72),
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function formatOtpRequestError(error: string) {
  const normalized = error.toLowerCase();

  if (normalized.includes("email rate limit exceeded")) {
    return "Too many sign-in codes were requested. Wait a minute, then try again.";
  }

  if (normalized.includes("rate limit")) {
    return "Too many attempts right now. Wait a minute, then try again.";
  }

  if (normalized.includes("invalid email") || normalized.includes("validate email") || normalized.includes("invalid format")) {
    return "Enter a valid email address.";
  }

  return error;
}

function formatOtpVerificationError(error: string) {
  const normalized = error.toLowerCase();

  // The server gives one answer for a wrong code and an old one.
  if (normalized.includes("expired") || normalized.includes("invalid")) {
    return "That code is wrong or too old. Check the newest email, or request a new code.";
  }

  return error;
}

function getAuthFieldStyle({ focused = false, readOnly = false }: { focused?: boolean; readOnly?: boolean }) {
  return {
    borderRadius: theme.radius.sheet,
    borderWidth: focused ? 1.5 : 1,
    borderColor: focused
      ? withAlpha(theme.colors.textPrimary, 0.28)
      : readOnly
        ? withAlpha(theme.colors.textPrimary, 0.14)
        : withAlpha(theme.colors.textPrimary, 0.18),
    backgroundColor: readOnly
      ? withAlpha(theme.colors.bgStrong, 0.78)
      : withAlpha(theme.colors.bgSurface, 0.86),
  };
}

export default function SignInScreen() {
  const router = useRouter();
  const { acceptCurrentLegalDocuments, enterReviewerPreview, isSendingOtp, isVerifyingOtp, mode, pendingEmail, sendEmailOtp, signOut, status, verifyEmailOtp } =
    useAuth();
  const [email, setEmail] = useState(pendingEmail ?? "");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [focusedField, setFocusedField] = useState<"email" | "otp" | null>(null);
  const [hasAcceptedLegal, setHasAcceptedLegal] = useState(false);
  const [isFinalizingLegalAcceptance, setIsFinalizingLegalAcceptance] = useState(false);
  const [step, setStep] = useState<"email" | "otp">("email");
  const [resendCooldown, setResendCooldown] = useState(0);
  const { height: windowHeight } = useWindowDimensions();
  const scrollRef = useRef<ScrollView | null>(null);
  const lastCodeRef = useRef<{ email: string; sentAt: number } | null>(null);
  const lastScrollOffsetYRef = useRef(0);
  const returnPathRef = useRef<string | null>(null);
  const lastAppStateRef = useRef(AppState.currentState);
  const restoreScrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
  const signInContentMinHeight = Math.max(490, windowHeight - 206);
  const emailButtonLabel = !hasAcceptedLegal ? "Accept terms to continue" : trimmedEmail ? "Send code" : "Type your email to continue";
  const isSubmitDisabled = isOtpStep
    ? normalizedCode.length < OTP_CODE_LENGTH || isVerifyingOtp || isFinalizingLegalAcceptance
    : !trimmedEmail || !hasAcceptedLegal || isSendingOtp || isResendBlocked;
  const isPrimaryActionEnabled = !isSubmitDisabled;
  const primaryActionBackground = isPrimaryActionEnabled
    ? theme.colors.textPrimary
    : withAlpha(theme.colors.bgElevated, 0.94);
  const primaryActionBorderColor = isPrimaryActionEnabled
    ? "transparent"
    : withAlpha(theme.colors.textPrimary, 0.12);
  const primaryActionTextColor = isPrimaryActionEnabled
    ? theme.colors.textInverse
    : withAlpha(theme.colors.textPrimary, 0.68);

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

      if (!/inactive|background/.test(previousAppState) || nextAppState !== "active") {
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
    if (!nextEmail || !hasAcceptedLegal || isSendingOtp || isResendBlocked) {
      return;
    }

    Keyboard.dismiss();
    setError(null);

    // Reviewer-only short-circuit: typing the documented appreview email
    // skips Supabase OTP entirely and enters the demo-mode preview that the
    // App Store reviewer can navigate without an email round-trip. Confirm
    // first so a typo doesn't trap a real user in demo mode.
    if (nextEmail === REVIEWER_PREVIEW_EMAIL) {
      Alert.alert(
        "Open demo preview?",
        "This bypasses sign-in and shows AddOne with sample data. Use the menu to exit demo and return to the real sign-in.",
        [
          { style: "cancel", text: "Cancel" },
          {
            text: "Open demo",
            onPress: () => {
              void enterReviewerPreview().then(() => {
                router.replace("/");
              });
            },
          },
        ],
      );
      return;
    }

    // Short-circuit pending-deletion accounts before Supabase sends an OTP
    // the user can never redeem. banned_until would cause verify to fail
    // with a generic "invalid code", which is misleading.
    const deletionStatus = await isEmailPendingDeletion(nextEmail);
    if (deletionStatus.pending) {
      setError(
        `This account is scheduled for deletion and cannot be signed into. To cancel the deletion, email ${ADDONE_SUPPORT_EMAIL} before the 7-day window closes.`,
      );
      return;
    }

    // Back from "Change email" with the same address: the server sends no second code this soon,
    // and the one just sent still works.
    const lastCode = lastCodeRef.current;
    const secondsLeft = lastCode ? OTP_RESEND_COOLDOWN_SECONDS - Math.floor((Date.now() - lastCode.sentAt) / 1000) : 0;
    if (!isOtpStep && lastCode?.email === nextEmail && secondsLeft > 0) {
      setEmail(nextEmail);
      setStep("otp");
      setCode("");
      setResendCooldown(secondsLeft);
      return;
    }

    const nextError = await sendEmailOtp(nextEmail);
    if (nextError) {
      setError(formatOtpRequestError(nextError));
      return;
    }

    lastCodeRef.current = { email: nextEmail, sentAt: Date.now() };
    setEmail(nextEmail);
    setStep("otp");
    setCode("");
    setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS);
  }

  async function handleVerifyOtp() {
    const nextEmail = email.trim().toLowerCase();
    if (!nextEmail || normalizedCode.length < OTP_CODE_LENGTH || isVerifyingOtp || isFinalizingLegalAcceptance) {
      return;
    }

    Keyboard.dismiss();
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
          setError(
            `This account is scheduled for deletion and cannot be signed into. To cancel the deletion, email ${ADDONE_SUPPORT_EMAIL} before the 7-day window closes.`,
          );
          return;
        }
        setError(formatOtpVerificationError(nextError));
        return;
      }

      const acceptanceError = await acceptCurrentLegalDocuments("sign_in");
      if (acceptanceError) {
        await signOut();
        setError(acceptanceError);
        return;
      }
    } catch (error) {
      await signOut();
      setError(error instanceof Error ? error.message : "AddOne could not record your legal acceptance. Please try again.");
    } finally {
      setIsFinalizingLegalAcceptance(false);
    }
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
            fontWeight:"600", fontSize: theme.typography.title.fontSize,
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
          {/*
            Controlled reveal: opacity starts at 0 on mount, waits 50ms
            for the stack transition to settle, then fades to 1 over
            260ms. `opacity: 0` on this wrapper propagates to all
            descendants on iOS — including native TextInput — so the
            email field cannot appear ahead of the fade.
          */}
          <Animated.View
            style={[
              { flex: 1, minHeight: signInContentMinHeight },
              contentRevealStyle,
            ]}
          >
            <View
              style={{
                width: "100%",
                maxWidth: theme.layout.narrowContentWidth,
                alignSelf: "center",
                flex: 1,
              }}
            >
              <ScreenSection style={{ flex: 1, gap: 0, paddingTop: 8, paddingBottom: 0 }}>
                {/*
                  Fixed-pixel spacer (was flex: 0.18/0.24). Prevents a
                  visible "jumps down" flash on route transition: iOS
                  native stack header animates its inset in over ~200-
                  400ms; with a flex spacer, the fraction-of-available-
                  height recomputes mid-animation and the logo shifts.
                  Pixel spacer is stable across the transition.
                */}
                <View style={{ height: Math.min(96, signInContentMinHeight * (isOtpStep ? 0.08 : 0.1)) }} />

                <Pressable
                  accessible={false}
                  delayLongPress={REVIEW_PREVIEW_LONG_PRESS_MS}
                  disabled={isOtpStep}
                  hitSlop={16}
                  onLongPress={handleOpenReviewPreview}
                  style={{
                    // Pin a fixed height so nothing below this reflows while
                    // the nav header / font metrics finish settling after a
                    // route transition (caused a visible "jumps down" flash
                    // on sign-out → sign-in). Logo is width:172, aspect
                    // 1745/249 ≈ 7.008 → height ≈ 24.5; 44 reserves padding
                    // comfortably and eliminates any layout shift.
                    height: 44,
                    alignItems: "center",
                    justifyContent: "flex-start",
                  }}
                >
                  <AddOneLogoWordmark color="#FFFFFF" opacity={0.9} width={172} />
                </Pressable>

                {/*
                  Kept as flex (NOT converted to pixel) — this spacer
                  compresses when the keyboard shows so the form block
                  below stays visible above the keyboard. Fixed pixel
                  locked the layout at the tall-viewport position and
                  shoved content into the keyboard region on focus.
                */}
                <View style={{ flex: isOtpStep ? 0.42 : 0.52, minHeight: 16 }} />

                <View
                  style={{
                    paddingBottom: theme.spacing[24],
                  }}
                >
                  <View style={{ gap: 24 }}>
                    {isOtpStep ? (
                      <View style={{ alignItems: "center", gap: 6 }}>
                        <Text
                          accessibilityRole="header"
                          style={{
                            color: theme.colors.textPrimary,
                            fontFamily: theme.typography.title.fontFamily,
                            fontSize: 30,letterSpacing:-.8,
                            fontWeight: "600",
                            lineHeight: 36,
                            maxWidth: 280,
                            textAlign: "center",
                          }}
                        >
                          Check your email
                        </Text>
                        <SectionCopy textAlign="center">{`Enter the ${OTP_CODE_LENGTH}-digit code sent to ${trimmedEmail}`}</SectionCopy>
                      </View>
                    ) : (
                      <View style={{ alignItems: "center" }}>
                        <Text accessibilityRole="header" style={{fontSize:32,fontWeight:"600",color:theme.colors.textPrimary,letterSpacing:-1,marginBottom:6}}>Sign in</Text>
                        <SectionCopy textAlign="center" tone="primary">
                          Connect your board and track your habit.
                        </SectionCopy>
                      </View>
                    )}

                    <GlassCard
                      style={
                        isOtpStep
                          ? {
                              gap: 18,
                              paddingHorizontal: 18,
                              paddingTop: 30,
                              paddingBottom: 18,
                              backgroundColor: withAlpha(theme.materials.panel.fill, 0.88),
                            }
                          : {
                              gap: 12,
                              paddingHorizontal: 0,
                              paddingVertical: 0,
                              backgroundColor: "transparent",
                              borderWidth: 0,
                              // The card is not drawn here, and its round corners would cut the field's.
                              borderRadius: 0,
                              overflow: "visible",
                              boxShadow: "none",
                            }
                      }
                    >
                      {error ? (
                        <View
                          style={{
                            borderRadius: theme.radius.card,
                            borderWidth: 1,
                            borderColor: withAlpha(theme.colors.statusErrorMuted, 0.22),
                            backgroundColor: withAlpha(theme.colors.statusErrorMuted, 0.12),
                            paddingHorizontal: 14,
                            paddingVertical: 14,
                          }}
                        >
                          <SectionCopy tone="error">{error}</SectionCopy>
                        </View>
                      ) : null}

                      {!isOtpStep ? (
                        <TextInput
                          autoCapitalize="none"
                          autoComplete="email"
                          autoCorrect={false}
                          autoFocus={FOCUS_FIRST_FIELD}
                          blurOnSubmit
                          keyboardType="email-address"
                          onChangeText={(value) => {
                            setEmail(value);
                            setError(null);
                          }}
                          onFocus={() => {
                            setFocusedField("email");
                          }}
                          onBlur={() => {
                            setFocusedField((current) => (current === "email" ? null : current));
                          }}
                          onSubmitEditing={() => {
                            void handleSendOtp();
                          }}
                          placeholder="Email"
                          placeholderTextColor={theme.colors.textMuted}
                          returnKeyType="send"
                          style={[
                            getAuthFieldStyle({ focused: focusedField === "email" }),
                            {
                              backgroundColor: withAlpha(theme.colors.bgCanvas, 0.38),
                              borderColor:
                                focusedField === "email"
                                  ? withAlpha("#A5C0E0", 0.6)
                                  : withAlpha("#8EA7C9", 0.36),
                              color: theme.colors.textPrimary,
                              fontFamily: theme.typography.body.fontFamily,
                              fontSize: theme.typography.body.fontSize,
                              fontWeight: "400",
                              letterSpacing: 0,
                              paddingHorizontal: 16,
                              paddingVertical: 16,
                              textAlign: "center",
                            },
                          ]}
                          value={email}
                        />
                      ) : (
                        <>
                          <TextInput
                            autoCapitalize="none"
                            autoComplete="one-time-code"
                            autoCorrect={false}
                            autoFocus={FOCUS_FIRST_FIELD}
                            blurOnSubmit
                            inputAccessoryViewButtonLabel=""
                            inputMode="numeric"
                            keyboardType={IS_IOS ? "number-pad" : "numeric"}
                            // A browser cuts pasted text to this length before the digits are picked out of it.
                            maxLength={process.env.EXPO_OS === "web" ? undefined : OTP_CODE_LENGTH}
                            onChangeText={(value) => {
                              setCode(value.replace(/\D+/g, "").slice(0, OTP_CODE_LENGTH));
                              setError(null);
                            }}
                            onFocus={() => {
                              setFocusedField("otp");
                            }}
                            onBlur={() => {
                              setFocusedField((current) => (current === "otp" ? null : current));
                            }}
                            onSubmitEditing={() => {
                              void handleVerifyOtp();
                            }}
                            placeholder={OTP_PLACEHOLDER}
                            placeholderTextColor={theme.colors.textMuted}
                            style={[
                              getAuthFieldStyle({ focused: focusedField === "otp" }),
                              {
                                color: theme.colors.textPrimary,
                                fontFamily: theme.typography.display.fontFamily,
                                fontWeight:"600", fontSize: theme.typography.title.fontSize,
                                fontVariant: ["tabular-nums"],
                                letterSpacing: 2,
                                lineHeight: theme.typography.title.lineHeight,
                                paddingHorizontal: 16,
                                paddingTop: 20,
                                paddingBottom: 16,
                                textAlign: "center",
                                textAlignVertical: "center",
                              },
                            ]}
                            textContentType="oneTimeCode"
                            value={code}
                          />
                        </>
                      )}

                      {!isOtpStep ? (
                        <LegalConsentRow
                          accepted={hasAcceptedLegal}
                          disabled={isSendingOtp || isVerifyingOtp || isFinalizingLegalAcceptance}
                          onOpenPrivacy={() => {
                            router.push("/privacy");
                          }}
                          onOpenTerms={() => {
                            router.push("/terms");
                          }}
                          onToggle={() => {
                            setHasAcceptedLegal((current) => !current);
                            setError(null);
                          }}
                        />
                      ) : null}

                      <Pressable
                        accessibilityRole="button"
                        disabled={isSubmitDisabled}
                        onPress={() => {
                          if (isOtpStep) {
                            void handleVerifyOtp();
                            return;
                          }

                          void handleSendOtp();
                        }}
                        style={{
                          alignItems: "center",
                          alignSelf: "stretch",
                          borderColor: primaryActionBorderColor,
                          borderWidth: isPrimaryActionEnabled ? 0 : 1,
                          justifyContent: "center",
                          minHeight: 58,
                          borderRadius: theme.radius.sheet,
                          backgroundColor: primaryActionBackground,
                          boxShadow: isPrimaryActionEnabled ? theme.shadows.panel : undefined,
                          paddingHorizontal: 0,
                        }}
                      >
                        {isSendingOtp || isVerifyingOtp || isFinalizingLegalAcceptance ? (
                          <ActivityIndicator color={primaryActionTextColor} />
                        ) : (
                          <Text
                            style={{
                              color: primaryActionTextColor,
                              fontFamily: theme.typography.label.fontFamily,
                              fontSize: 17,fontWeight:"600",
                              lineHeight: 22,
                            }}
                          >
                            {isOtpStep ? "Continue" : emailButtonLabel}
                          </Text>
                        )}
                      </Pressable>

                      {isOtpStep ? (
                        <View
                          style={{
                            alignSelf: "stretch",
                            flexDirection: "row",
                            position: "relative",
                          }}
                        >
                          <View
                            pointerEvents="none"
                            style={{
                              position: "absolute",
                              left: "50%",
                              top: 0,
                              bottom: 0,
                              width: 1,
                              marginLeft: -0.5,
                              backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
                            }}
                          />
                          <InlineTextAction
                            label="Change email"
                            onPress={() => {
                              setStep("email");
                              setCode("");
                              setError(null);
                              setResendCooldown(0);
                            }}
                          />
                          <InlineTextAction
                            disabled={isSendingOtp || isVerifyingOtp || isResendBlocked}
                            label={isResendBlocked ? `Retry in ${resendCooldown}s` : "Resend"}
                            onPress={() => {
                              void handleSendOtp();
                            }}
                          />
                        </View>
                      ) : null}
                    </GlassCard>
                  </View>
                </View>

                {/*
                  Kept as flex (NOT converted to pixel) — same reasoning
                  as the spacer above the form block. This tail spacer
                  lets the bottom content collapse upward into the
                  keyboard-adjusted viewport instead of pushing it off.
                */}
                <View style={{ flex: isOtpStep ? 1.16 : 1.34 }} />

                <View
                  style={{
                    alignItems: "center",
                    paddingBottom: theme.spacing[12],
                  }}
                >
                  <Text
                    style={{
                      color: theme.colors.textMuted,
                      fontFamily: theme.typography.body.fontFamily,
                      fontSize: 13,
                      lineHeight: 18,
                      textAlign: "center",
                    }}
                  >
                    Simple idea taken seriously
                  </Text>
                </View>
              </ScreenSection>
            </View>
          </Animated.View>
        </FormArea>
      </ScreenScrollView>
    </>
  );
}
