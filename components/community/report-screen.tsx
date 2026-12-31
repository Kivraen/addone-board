// C6: report a person. A reason from the list, an optional note, Send.
// Who is handed over in memory (lib/community/report-target.ts) by the page
// that opened Report, so it works after a block and costs no lookup.

import { useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { useCommunityActions } from "@/hooks/use-community";
import { clearReportTarget, reportTarget } from "@/lib/community/report-target";
import { withAlpha } from "@/lib/color";
import { classifyCommunityError, REPORT_NOTE_MAX, REPORT_REASONS, reportFormState, nameWithHandle } from "@/lib/community/rules";
import type { ReportReason } from "@/lib/community/types";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import { Body, Button, CommunityScreen, Divider, ListCard, Notice, StateCard } from "./community-ui";
import { TextField } from "@/components/ui/text-field";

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
          body="Open Report from their page."
          icon="person"
          onAction={back}
          title="Who do you want to report?"
        />
      ) : result === "ok" ? (
        <StateCard
          actionLabel="Done"
          body="Thanks. We look at reports as soon as we can, usually within 24 hours. The person isn’t told who sent it."
          icon="checkCircle"
          onAction={back}
          title="Report sent"
        />
      ) : result === "rate_limited" ? (
        <StateCard
          actionLabel="Done"
          body="You’ve sent the most reports allowed today. Try again tomorrow, or block them now."
          icon="wait"
          onAction={back}
          title="Too many reports today"
        />
      ) : (
        <>
          <Body>{`What’s wrong with ${nameWithHandle(person.displayName, person.handle)}?`}</Body>
          <ListCard>
            {REPORT_REASONS.map((option, index) => {
              const selected = option.value === reason;
              return (
                <View key={option.value}>
                  {index > 0 ? <Divider /> : null}
                  <Press
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    aria-checked={selected}
                    onPress={() => setReason(option.value)}
                    style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 54 }}
                  >
                    <Text style={{ flex: 1, color: theme.colors.textPrimary, fontSize: 17, letterSpacing: -0.3 }}>{option.label}</Text>
                    <View
                      style={{
                        alignItems: "center",
                        justifyContent: "center",
                        width: 22,
                        height: 22,
                        borderRadius: 11,
                        borderWidth: 1.5,
                        borderColor: selected ? theme.colors.control : withAlpha(theme.colors.textPrimary, 0.3),
                        backgroundColor: selected ? theme.colors.control : "transparent",
                      }}
                    >
                      {selected ? <Icon color={theme.colors.textInverse} name="check" size={12} weight="semibold" /> : null}
                    </View>
                  </Press>
                </View>
              );
            })}
          </ListCard>
          <TextField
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
          <View style={{ gap: 16 }}>
            <Button disabled={!form.canSubmit} label="Send report" loading={report.isPending} onPress={() => void send()} />
            <Body tone="quiet" center>
              Reporting doesn’t block them. You can do that on their page.
            </Body>
          </View>
        </>
      )}
    </CommunityScreen>
  );
}
