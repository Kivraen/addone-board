// App Store Guideline 1.2(b): users exposed to other users' UGC (display
// name, avatar, habit name) must have a visible path to report objectionable
// content. This component renders a compact overflow button + ActionSheet
// that fires a mailto: to support@justadd.one with the reported party's
// identifiers pre-filled so the triage person knows which account to review.
// Paired with the "zero tolerance" + 24h response SLA in app/terms.tsx.
//
// Removal/block is handled by the existing revokeViewer (owner side) and
// leaveSharedBoard (viewer side) flows reachable from the requests and
// arrange screens; this file intentionally does NOT duplicate that action —
// Report is the thing that was missing for 1.2 compliance.

import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { Pressable } from "react-native";

import { Icon } from "@/components/ui/icon";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { theme } from "@/constants/theme";
import { showDialog, showMenu } from "@/lib/dialog";
import { triggerNavigationHaptic } from "@/lib/haptics";

interface ReportUserOverflowProps {
  displayName: string | null | undefined;
  context: string; // "shared board viewer" | "approved friend" etc — free-form triage hint
  userId?: string | null;
  size?: number;
}

function buildReportMailto(params: ReportUserOverflowProps) {
  const subject = encodeURIComponent(
    `AddOne report: ${params.displayName?.trim() || "unknown user"}`,
  );
  const lines = [
    "Hi AddOne,",
    "",
    "I'm reporting a user for objectionable content or abusive behavior.",
    "",
    `Reported user: ${params.displayName?.trim() || "(unknown)"}`,
    params.userId ? `Reported user id: ${params.userId}` : null,
    `Context: ${params.context}`,
    "",
    "What I saw (please describe the content):",
    "",
    "",
    "-- Sent from the AddOne app report flow.",
  ].filter((line) => line !== null);
  const body = encodeURIComponent(lines.join("\n"));

  return `mailto:${ADDONE_SUPPORT_EMAIL}?subject=${subject}&body=${body}`;
}

export async function reportByMail(params: ReportUserOverflowProps) {
  const url = buildReportMailto(params);
  try {
    await Linking.openURL(url);
  } catch {
    await Clipboard.setStringAsync(`${ADDONE_SUPPORT_EMAIL}\n\n${decodeURIComponent(url.split("?body=")[1] ?? "")}`);
    showDialog(
      "Mail didn't open",
      `The report address and draft were copied. Please send the report to ${ADDONE_SUPPORT_EMAIL}.`,
    );
  }
}

export function ReportUserOverflow(props: ReportUserOverflowProps) {
  const size = props.size ?? 32;

  function openMenu() {
    triggerNavigationHaptic();

    const name = props.displayName?.trim() || "user";
    showMenu(name, [{ destructive: true, label: `Report ${name}`, onPress: () => void reportByMail(props) }]);
  }

  return (
    <Pressable
      accessibilityLabel={`Report ${props.displayName?.trim() || "user"}`}
      accessibilityRole="button"
      hitSlop={Math.max(0, (44 - size) / 2)}
      onPress={openMenu}
      style={({ pressed }) => ({
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        opacity: pressed ? 0.5 : 1,
      })}
    >
      <Icon color={theme.colors.textSecondary} name="more" size={18} />
    </Pressable>
  );
}
