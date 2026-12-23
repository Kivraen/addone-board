import { useState } from "react";
import { View } from "react-native";

import { GlassCard } from "@/components/ui/glass-card";
import { useCommunityActions } from "@/hooks/use-community";
import { classifyCommunityError, DISPLAY_NAME_MAX, profileStatusMessage, validateDisplayName } from "@/lib/community/rules";
import type { BoardChoice } from "@/lib/community/types";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import { Body, Button, Headline, Notice } from "./community-ui";
import { CommunityTextField } from "./community-text-field";

/**
 * Asked once of people whose boards were private before boards were shown to
 * everyone. Nothing is shown until they press "Show my board".
 */
export function ShowBoardCard({ choice, inBoardSettings = false }: { choice: BoardChoice; inBoardSettings?: boolean }) {
  const { setBoardsShown } = useCommunityActions();
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const several = choice.boards > 1;
  const pending = setBoardsShown.isPending ? setBoardsShown.variables?.shown : null;

  async function answer(shown: boolean) {
    if (setBoardsShown.isPending) return;
    const nameProblem = shown && choice.needsName ? validateDisplayName(name) : null;
    setProblem(nameProblem);
    if (nameProblem) return;
    try {
      const status = await setBoardsShown.mutateAsync({ shown, displayName: shown && choice.needsName ? name : null });
      if (status !== "ok") {
        triggerPrimaryActionFailureHaptic();
        setProblem(profileStatusMessage(status) ?? "Try again.");
        return;
      }
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      setProblem(classifyCommunityError(error).title);
    }
  }

  return (
    <GlassCard style={{ gap: 18, paddingHorizontal: 20, paddingVertical: 22 }}>
      <View style={{ gap: 6 }}>
        <Headline>{several ? "Show your boards to everyone?" : "Show your board to everyone?"}</Headline>
        <Body>People on AddOne can see your name, habit and progress, and follow you.</Body>
      </View>
      {choice.needsName ? (
        <CommunityTextField
          autoCapitalize="words"
          autoComplete="name"
          label="Your name"
          maxLength={DISPLAY_NAME_MAX}
          onChangeText={(value) => {
            setName(value);
            setProblem(null);
          }}
          value={name}
        />
      ) : null}
      {problem ? <Notice text={problem} tone="error" /> : null}
      <View style={{ gap: 10 }}>
        <Button label={several ? "Show my boards" : "Show my board"} loading={pending === true} onPress={() => void answer(true)} />
        <Button label={several ? "Keep them hidden" : "Keep it hidden"} loading={pending === false} onPress={() => void answer(false)} tone="secondary" />
      </View>
      <Body center tone="quiet">
        {several ? "Hidden boards are still seen" : "A hidden board is still seen"} by people you follow and by friends you already share with.
        {inBoardSettings ? "" : " You can change this in board settings."}
      </Body>
    </GlassCard>
  );
}
