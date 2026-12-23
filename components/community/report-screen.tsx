// C6: report a person. A reason from the list, an optional note, Send.
// Who is handed over in memory (lib/community/report-target.ts) by the page
// that opened Report, so it works after a block and costs no lookup.

import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { theme } from "@/constants/theme";
import { useCommunityActions } from "@/hooks/use-community";
import { clearReportTarget, reportTarget } from "@/lib/community/report-target";
import { withAlpha } from "@/lib/color";
import { classifyCommunityError, REPORT_NOTE_MAX, REPORT_REASONS, reportFormState } from "@/lib/community/rules";
import type { ReportReason } from "@/lib/community/types";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import { Body, Button, CommunityScreen, Divider, ListCard, Notice, StateCard } from "./community-ui";
import { CommunityTextField } from "./community-text-field";

export function CommunityReportScreen() {
  const router = useRouter();
  const [person] = useState(() => reportTarget());
  const { report } = useCommunityActions();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState("");
  const [result, setResult] = useState<"ok" | "rate_limited" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = reportFormState({ reason, note });

  async function send() {
    if (!person || !reason || !form.canSubmit) return;
    setError(null);
    try {
      const status = await report.mutateAsync({ userId: person.userId, reason, note: note.trim() || null });
      setResult(status);
      if (status === "ok") {
        clearReportTarget();
        triggerPrimaryActionSuccessHaptic();
      }
      else triggerPrimaryActionFailureHaptic();
    } catch (failure) {
      triggerPrimaryActionFailureHaptic();
      setError(classifyCommunityError(failure).title);
    }
  }

  const back = () => (router.canGoBack() ? router.back() : router.replace("/friends"));

  return (
    <CommunityScreen title="Report">
      {!person ? (
        <StateCard
          actionLabel="Back"
          body="Open Report from their page, or from your Blocked list in Community. If they bothered you, you can also contact support."
          icon="person-outline"
          onAction={back}
          title="Who do you want to report?"
        />
      ) : result === "ok" ? (
        <StateCard
          actionLabel="Done"
          body="Thanks. A person reads every report within 24 hours. They aren't told who sent it."
          icon="checkmark-circle-outline"
          onAction={back}
          title="Report sent"
        />
      ) : result === "rate_limited" ? (
        <StateCard
          actionLabel="Done"
          body="You've sent the most reports allowed today. Try again tomorrow, or block them now."
          icon="hourglass-outline"
          onAction={back}
          title="Too many reports today"
        />
      ) : (
        <>
          <Body>{`What's wrong with ${person.displayName}${person.handle ? ` (@${person.handle})` : ""}?`}</Body>
          <ListCard>
            {REPORT_REASONS.map((option, index) => {
              const selected = option.value === reason;
              return (
                <View key={option.value}>
                  {index > 0 ? <Divider /> : null}
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => setReason(option.value)}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, opacity: pressed ? 0.6 : 1 })}
                  >
                    <Text style={{ flex: 1, color: theme.colors.textPrimary, fontSize: 16 }}>{option.label}</Text>
                    <View
                      style={{
                        alignItems: "center",
                        justifyContent: "center",
                        width: 22,
                        height: 22,
                        borderRadius: 11,
                        borderWidth: 1.5,
                        borderColor: selected ? theme.colors.accentSuccess : withAlpha(theme.colors.textPrimary, 0.3),
                        backgroundColor: selected ? theme.colors.accentSuccess : "transparent",
                      }}
                    >
                      {selected ? <Ionicons color={theme.colors.textInverse} name="checkmark" size={14} /> : null}
                    </View>
                  </Pressable>
                </View>
              );
            })}
          </ListCard>
          <CommunityTextField
            error={form.noteTooLong ? `At most ${REPORT_NOTE_MAX} characters.` : null}
            helper="Optional. What happened, and where."
            label="Note"
            maxLength={REPORT_NOTE_MAX + 50}
            multiline
            onChangeText={setNote}
            placeholder="Add details"
            style={{ minHeight: 96, paddingTop: 14, textAlignVertical: "top" }}
            value={note}
          />
          {error ? <Notice text={error} tone="error" /> : null}
          <Button disabled={!form.canSubmit} label="Send report" loading={report.isPending} onPress={() => void send()} />
          <Body tone="quiet" center>
            Reporting doesn't block them. Blocking is separate, from their page or Blocked in Community.
          </Body>
        </>
      )}
    </CommunityScreen>
  );
}
