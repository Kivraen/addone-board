import { useState } from "react";
import { useWindowDimensions, View } from "react-native";

import { OwnBoard } from "@/components/board/own-board";
import { DialogHeading } from "@/components/ui/dialog-content";
import { useCommunityActions } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { checkNames, classifyCommunityError, DISPLAY_NAME_MAX, NAME_PROBLEMS, profileStatusMessage } from "@/lib/community/rules";
import type { BoardChoice } from "@/lib/community/types";
import { showSheet } from "@/lib/dialog";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { isWideWebLayout } from "@/lib/web-layout";

import { Body, Button, Notice } from "./community-ui";
import { TextField } from "@/components/ui/text-field";

/**
 * Asked once of people whose boards were private before boards were shown to
 * everyone. Nothing is shown until they press "Show my board".
 */
export function ShowBoardQuestion({ choice, inBoardSettings = false, onAnswered }: { choice: BoardChoice; inBoardSettings?: boolean; onAnswered?: () => void }) {
  const { setBoardsShown } = useCommunityActions();
  const { devices } = useDevices();
  // On a computer the board already stands beside its settings.
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { isFetchingProfile, isProfileKnown, profile, profileError, retryProfile, saveNames } = useSocialProfile();
  // null: not typed in yet, so what the account already knows shows up as soon as it is read.
  const [typed, setTyped] = useState<{ first: string | null; last: string | null }>({ first: null, last: null });
  const first = typed.first ?? profile.firstName ?? "";
  const last = typed.last ?? profile.lastName ?? "";
  const [problem, setProblem] = useState<string | null>(null);
  // The name has to be on the screen before it goes public.
  const isNameUnknown = !choice.needsName && !isProfileKnown;
  const several = choice.boards > 1;
  const [saving, setSaving] = useState(false);
  const pending = saving ? true : setBoardsShown.isPending ? setBoardsShown.variables?.shown : null;

  function type(next: Partial<typeof typed>) {
    setTyped((current) => ({ ...current, ...next }));
    setProblem(null);
  }

  async function answer(shown: boolean) {
    if (saving || setBoardsShown.isPending || (shown && isNameUnknown)) return;
    const names = shown && choice.needsName ? checkNames(first, last) : null;
    const nameProblem = !names || (names.ok && names.shown) ? null : !names.ok && names.problem === "tooLong" ? NAME_PROBLEMS.tooLong : "Add your first and last name.";
    setProblem(nameProblem);
    if (nameProblem) return;
    setSaving(shown);
    try {
      if (names?.ok) await saveNames({ firstName: names.first, lastName: names.last });
      const status = await setBoardsShown.mutateAsync({ shown, displayName: names?.ok ? names.shown : null });
      if (status !== "ok") {
        triggerPrimaryActionFailureHaptic();
        setProblem(profileStatusMessage(status) ?? "Try again.");
        return;
      }
      triggerPrimaryActionSuccessHaptic();
      onAnswered?.();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      setProblem(classifyCommunityError(error).title);
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={{ gap: 24 }}>
      {devices[0] && !(inBoardSettings && wide) ? <OwnBoard device={devices[0]} /> : null}
      <DialogHeading
        message={
          choice.needsName
            ? "Everyone on AddOne will see your first and last name, your habit and progress, and can follow you."
            : `Everyone on AddOne will see your name${isProfileKnown ? `, ${profile.displayName}` : ""}, your habit and progress, and can follow you.`
        }
      >
        {several ? "Show your boards to everyone?" : "Show your board to everyone?"}
      </DialogHeading>
      {choice.needsName ? (
        <View style={{ flexDirection: "row", gap: 12 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <TextField autoCapitalize="words" autoComplete="given-name" label="First name" maxLength={DISPLAY_NAME_MAX} onChangeText={(value) => type({ first: value })} value={first} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <TextField autoCapitalize="words" autoComplete="family-name" label="Last name" maxLength={DISPLAY_NAME_MAX} onChangeText={(value) => type({ last: value })} value={last} />
          </View>
        </View>
      ) : null}
      {problem ? <Notice text={problem} tone="error" /> : null}
      {isNameUnknown && profileError && !isFetchingProfile ? <Notice text="Your name could not be loaded." tone="error" /> : null}
      <View style={{ gap: 10 }}>
        {isNameUnknown && profileError ? (
          <Button label="Try again" loading={isFetchingProfile} onPress={() => void retryProfile()} />
        ) : (
          <Button disabled={isNameUnknown} label={several ? "Show my boards" : "Show my board"} loading={pending === true} onPress={() => void answer(true)} />
        )}
        <Button label={several ? "Keep them hidden" : "Keep it hidden"} loading={pending === false} onPress={() => void answer(false)} tone="secondary" />
      </View>
      <Body center tone="quiet">
        {several ? "Hidden boards are still seen" : "A hidden board is still seen"} by people you follow and by friends you already share with.
        {inBoardSettings ? "" : " You can change this in board settings."}
      </Body>
    </View>
  );
}

export function askToShowBoard(choice: BoardChoice) {
  showSheet(choice.boards > 1 ? "Show your boards" : "Show your board", (close) => <ShowBoardQuestion choice={choice} onAnswered={close} />);
}
