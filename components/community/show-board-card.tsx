import { type RefObject, useMemo, useRef, useState } from "react";
import { Keyboard, Text, type TextInputInstance, View } from "react-native";

import { DialogHeading } from "@/components/ui/dialog-content";
import { TextField } from "@/components/ui/text-field";
import { theme } from "@/constants/theme";
import { useBoardVisibility, useCommunityActions, useCommunityScope } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { useStartBoardSetup } from "@/hooks/use-start-board-setup";
import {
  checkNames,
  classifyCommunityError,
  cleanDisplayName,
  DISPLAY_NAME_MAX,
  isShown,
  keepHidesHabitCopy,
  maybeSharedCopy,
  NAME_PROBLEMS,
  normalizeHandleInput,
  profileStatusField,
  profileStatusMessage,
  SHARING,
  sharingMeans,
  suggestUsername,
  usernameKeptCopy,
  usernameTakenCopy,
  validateHandle,
} from "@/lib/community/rules";
import type { BoardChoice } from "@/lib/community/types";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { withReadLimit } from "@/lib/read-limit";
import { isUsernameConflictError } from "@/lib/supabase/addone-repository";
import type { AddOneDevice } from "@/types/addone";

import { Button, Notice } from "./community-ui";
import { useStacked } from "./people-cards";
import { SharingCard } from "./sharing-card";

const STILL_SHARED = "What you share now is still shared.";

/**
 * Accounts with a "Share" that got no answer: it may have reached the server all the same. Kept here,
 * so that it is still known when the question is closed and opened again.
 */
const unclearShares = new Set<string>();

/**
 * The question who sees the board: its words, the name and @username it needs, and the answer.
 * `before` runs before the answer is sent; the problem it returns calls it off. `onAnswered` runs after it.
 */
export function useShowBoardQuestion({ before, choice, hasDays, onAnswered, settingsOf }: { before?: () => Promise<string | null>; choice: BoardChoice | null; /** The board brings days of its own: they are shown too. */ hasDays: boolean; onAnswered?: () => void; settingsOf?: AddOneDevice }) {
  const { backend, scope } = useCommunityScope();
  const { setBoardsShown, showAppHabit } = useCommunityActions();
  const { isFetchingProfile, isProfileKnown, profile, profileError, retryProfile, saveNames, saveUsername } = useSocialProfile();
  // null: not typed in yet, so what the account already knows shows up as soon as it is read.
  const [typed, setTyped] = useState<{ first: string | null; last: string | null; username: string | null }>({ first: null, last: null, username: null });
  const firstField = useRef<TextInputInstance>(null);
  const lastField = useRef<TextInputInstance>(null);
  const usernameField = useRef<TextInputInstance>(null);
  const isStacked = useStacked();
  const [problem, setProblem] = useState<{ field?: "name" | "username"; text: string } | null>(null);
  // The name they have was refused: another one is asked for.
  const [isNameRefused, setNameRefused] = useState(false);
  const needsName = choice?.needsName === true || isNameRefused;
  const needsUsername = isProfileKnown && !profile.username;
  // Name and username have to be on the screen before they go public.
  const isNameUnknown = !isProfileKnown;
  const first = typed.first ?? profile.firstName ?? "";
  const last = typed.last ?? profile.lastName ?? "";
  const name = needsName ? cleanDisplayName(`${first} ${last}`) : isProfileKnown ? profile.displayName : "";
  const username = profile.username || (typed.username ?? (isProfileKnown ? suggestUsername(name, "") : ""));
  // A habit in the app is asked about in its settings only: Everyone lists boards. It is hidden as it is, and
  // its answer is about nothing else: People still asks about the first board.
  const habit = settingsOf?.inApp === true;
  const several = !habit && (choice?.boards ?? 0) > 1;
  const thing = habit ? "habit" : several ? "boards" : "board";
  const { devices } = useDevices();
  const appHabit = habit ? undefined : devices.find((device) => device.inApp);
  const visibility = useBoardVisibility(devices.map((device) => device.id));
  const sharesHabit = appHabit !== undefined && isShown(visibility.byDeviceId[appHabit.id]?.visibility);
  // Something of theirs is shared already, the habit in the app or a single board.
  const staysShared = devices.some((device) => isShown(visibility.byDeviceId[device.id]?.visibility));
  // The answer that is on its way.
  const [pending, setSaving] = useState<boolean | null>(null);
  // The idea that was offered after a refusal.
  const offered = useRef<string | null>(null);

  function type(next: Partial<typeof typed>) {
    setTyped((current) => ({ ...current, ...next }));
    setProblem(null);
  }

  /**
   * Says what is wrong, at the field: on a phone it can be out of sight. With very large text the
   * field alone fills what the keyboard leaves free, so it stands by the button that was pressed.
   */
  function refuse(text: string, field?: RefObject<TextInputInstance | null>) {
    triggerPrimaryActionFailureHaptic();
    if (isStacked) {
      Keyboard.dismiss();
      return setProblem({ text });
    }
    setProblem({ field: !field ? undefined : field === usernameField ? "username" : "name", text });
    // Once the fields can be typed in again.
    if (field) setTimeout(() => field.current?.focus(), 60);
  }

  /** Read now: a stored answer can be older than what others see. */
  async function isAllHidden() {
    if (unclearShares.has(scope) || devices.length === 0) return false;
    try {
      const now = await withReadLimit(backend.fetchBoardVisibility(devices.map((device) => device.id)));
      return devices.every((device) => now[device.id] !== undefined && !isShown(now[device.id].visibility));
    } catch {
      return false;
    }
  }

  async function answer(shown: boolean) {
    if (pending !== null || (shown && isNameUnknown)) return;
    setProblem(null);
    const names = shown && needsName ? checkNames(first, last) : null;
    if (names && !(names.ok && names.shown)) {
      const isFirst = names.ok || names.field === "first";
      return refuse(!names.ok && names.problem === "tooLong" ? NAME_PROBLEMS.tooLong : SHARING.missingName, isFirst ? firstField : lastField);
    }
    const usernameProblem = shown && needsUsername ? validateHandle(username) : null;
    if (usernameProblem) return refuse(usernameProblem, usernameField);
    setSaving(shown);
    try {
      const calledOff = before ? await before() : null;
      if (calledOff) return refuse(unclearShares.has(scope) ? `${calledOff} Your ${thing} may be shared already.` : !shown && staysShared ? `${calledOff} ${STILL_SHARED}` : calledOff);
      if (names?.ok) await saveNames({ firstName: names.first, lastName: names.last });
      if (shown && needsUsername) {
        try {
          const chosen = normalizeHandleInput(username);
          const saved = await saveUsername(chosen);
          // Chosen on another device meanwhile: it has to be on the screen before it goes public.
          if (saved !== chosen) return refuse(usernameKeptCopy(saved));
        } catch (error) {
          if (!isUsernameConflictError(error)) throw error;
          // The idea was refused too: a number doesn't help, as with a word nobody can have.
          const next = offered.current === username ? "" : suggestUsername(username, "", 10 + Math.floor(Math.random() * 90));
          offered.current = next;
          setTyped((current) => ({ ...current, username: next || username }));
          return refuse(usernameTakenCopy(username, next), usernameField);
        }
      }
      const displayName = names?.ok ? names.shown : null;
      const wasUnclear = unclearShares.has(scope);
      if (shown) unclearShares.add(scope);
      const status = settingsOf?.inApp ? await showAppHabit.mutateAsync({ deviceId: settingsOf.id, displayName }) : await setBoardsShown.mutateAsync({ shown, displayName });
      if (status !== "ok") {
        // A clear no: this "Share" did nothing.
        if (status !== "unknown" && !wasUnclear) unclearShares.delete(scope);
        const isName = profileStatusField(status) === "displayName";
        if (isName) setNameRefused(true);
        return refuse(status === "unknown" && unclearShares.has(scope) ? maybeSharedCopy("We couldn't save this", thing) : (profileStatusMessage(status) ?? "Try again."), isName ? firstField : undefined);
      }
      unclearShares.delete(scope);
      triggerPrimaryActionSuccessHaptic();
      onAnswered?.();
    } catch (error) {
      // Setup ends all the same once everything is seen to be hidden, and People asks again.
      if (!shown && onAnswered && (await isAllHidden())) return onAnswered();
      const { title } = classifyCommunityError(error);
      refuse(unclearShares.has(scope) ? maybeSharedCopy(title, thing) : !shown && staysShared ? `${title}. ${STILL_SHARED} Try again.` : title);
    } finally {
      setSaving(null);
    }
  }

  const isBusy = pending !== null;
  const means = sharingMeans(thing, { hasDays });
  // Above the field: on a phone the keyboard covers what is below it.
  const noticeFor = (field: "name" | "username") => (problem?.field === field ? <Notice text={problem.text} tone="error" /> : null);
  return {
    answer,
    /** The person as others would see them. */
    asSeen: { avatarUrl: isProfileKnown ? profile.avatarUrl : null, name, username: normalizeHandleInput(username) },
    fields:
      isProfileKnown && (needsName || needsUsername) ? (
        <View style={{ gap: 16 }}>
          {noticeFor("name")}
          {needsName ? (
            <View style={{ flexDirection: "row", gap: 12 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <TextField autoCapitalize="words" autoComplete="given-name" editable={!isBusy} label="First name" maxLength={DISPLAY_NAME_MAX} onChangeText={(value) => type({ first: value })} ref={firstField} value={first} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <TextField autoCapitalize="words" autoComplete="family-name" editable={!isBusy} label="Last name" maxLength={DISPLAY_NAME_MAX} onChangeText={(value) => type({ last: value })} ref={lastField} value={last} />
              </View>
            </View>
          ) : null}
          {noticeFor("username")}
          {needsUsername ? (
            <TextField
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect={false}
              editable={!isBusy}
              label="Username"
              maxLength={30}
              onChangeText={(value) => type({ username: value.replace(/^@+/, "") })}
              prefix="@"
              ref={usernameField}
              spellCheck={false}
              value={username}
            />
          ) : null}
        </View>
      ) : null,
    habit,
    isNameUnknown,
    /** What each answer means. */
    lines: means,
    /** "Keep private" hides more than this board. Stands above the buttons, or it is read too late. */
    hidesToo: sharesHabit ? keepHidesHabitCopy(appHabit.name) : null,
    pending,
    /** Stands by the buttons. */
    problemNotice: problem && !problem.field ? <Notice text={problem.text} tone="error" /> : isNameUnknown && profileError && !isFetchingProfile ? <Notice text="Your name could not be loaded." tone="error" /> : null,
    /** The name could not be read: sharing waits for it. */
    retryName: isNameUnknown && profileError ? { isBusy: isFetchingProfile, run: () => void retryProfile() } : null,
    /** Beside the button while they type: the card and the username can be out of sight. */
    sharedAs: needsName || needsUsername ? [name, username && `@${normalizeHandleInput(username)}`].filter(Boolean).join(", ") || "…" : null,
    shareLabel: `Share my ${thing}`,
    title: `Share your ${thing}?`,
  };
}

/** What each answer means, under the question or its buttons. */
export function SharingLines({ lines }: { lines: string[] }) {
  return (
    <View style={{ gap: 4 }}>
      {lines.map((line) => (
        <Text key={line} style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 19, letterSpacing: -0.05 }}>{line}</Text>
      ))}
    </View>
  );
}

/**
 * For whoever has a board and wasn't asked in setup: before People opens. The board stays
 * hidden until they press "Share", and nobody else's board is read before either answer.
 */
export function ShowBoardQuestion({ choice, settingsOf }: { choice: BoardChoice; /** Asked in the settings of this board. */ settingsOf?: AddOneDevice }) {
  const { devices, unfinishedSetup } = useDevices();
  const startBoardSetup = useStartBoardSetup();
  const pictured = useMemo(() => settingsOf ?? devices.find((device) => !device.inApp) ?? devices[0], [devices, settingsOf]);
  const question = useShowBoardQuestion({ choice, hasDays: (pictured?.recordedDaysTotal ?? 0) > 0, settingsOf });
  // "Share" is for all boards. One without a habit yet would go public under its placeholder name.
  const finishFirst = !question.habit && unfinishedSetup !== null;

  return (
    <View style={{ gap: 24 }}>
      {finishFirst ? (
        <DialogHeading message="Then you can share it, or keep it private.">Finish setting up your board</DialogHeading>
      ) : (
        <>
          <DialogHeading message={SHARING.intro}>{question.title}</DialogHeading>
          {pictured ? <SharingCard device={pictured} {...question.asSeen} /> : null}
          {question.fields}
        </>
      )}
      {question.hidesToo ? <SharingLines lines={[question.hidesToo]} /> : null}
      <View style={{ gap: 10 }}>
        {question.problemNotice}
        {finishFirst ? (
          <Button label="Finish board setup" onPress={() => void startBoardSetup()} />
        ) : question.retryName ? (
          <Button label="Try again" loading={question.retryName.isBusy} onPress={question.retryName.run} />
        ) : (
          <Button disabled={question.isNameUnknown || question.pending === false} label={question.shareLabel} loading={question.pending === true} onPress={() => void question.answer(true)} />
        )}
        {question.habit || (settingsOf && choice.answered) ? null : (
          <Button disabled={question.pending === true} label={SHARING.keep} loading={question.pending === false} onPress={() => void question.answer(false)} tone="secondary" />
        )}
      </View>
      <SharingLines lines={finishFirst ? [question.lines.private] : [question.lines.shared, question.lines.private]} />
    </View>
  );
}
