import type { ReactNode } from "react";
import { Pressable, Text, useWindowDimensions } from "react-native";
import type { PrimaryActionState } from "@/components/ui/primary-action-button";
import type { SimpleBoardStats } from "@/lib/board-stats";
import { StudioHome, StudioHomeWide } from "./studio-home";

export const homeBackground = "#090A0B";

export type HomeDesignProps = {
  trend: number[];
  name: string;
  subtitle: string;
  date: string;
  status: string;
  statusColor: string;
  refreshing: boolean;
  count: number;
  target: number;
  successful: number;
  weeks: number | null;
  days: number;
  /** Set for a Simple board: Home shows Streak, Days logged and Last 30 days instead of the weekly stats. */
  simple?: SimpleBoardStats | null;
  state: PrimaryActionState;
  note: string | null;
  error: boolean;
  recovery: boolean;
  /** Set while the board is offline: the status is a button that explains it. */
  onStatus?: () => void;
  /** The status is a problem, such as a board that is offline. */
  statusWarns?: boolean;
  onSettings: () => void;
  onHistory: () => void;
  onRecovery: () => void;
  board: ReactNode;
  /** Who cheered since yesterday; it draws nothing on other days. */
  cheers?: ReactNode;
  minHeight: number;
  /** The check-in button on the page itself: a computer, where there is no bar to hold it. */
  action?: ReactNode;
};

export function HomeDesign(p: HomeDesignProps) {
  const { width } = useWindowDimensions();
  const side = p.action ? 0 : Math.round(Math.min(width, 520) * 0.062);
  const notice = p.note ? (
    <Text
      style={{
        marginHorizontal: side,
        fontSize: 15,
        lineHeight: 21,
        color: p.error ? "#F5897D" : "#ADAFB4",
      }}
    >
      {p.note}
    </Text>
  ) : null;
  const recovery = p.recovery ? (
    <Pressable
      onPress={p.onRecovery}
      accessibilityRole="button"
      style={{
        alignItems: "center",
        justifyContent: "center",
        marginHorizontal: side,
        marginTop: notice ? 12 : 0,
        borderRadius: 16,
        minHeight: 56,
        backgroundColor: "#F9FAFC",
      }}
    >
      <Text style={{ color: homeBackground, fontSize: 17, fontWeight: "600" }}>
        {p.status === "Restoring" ? "View recovery" : "Reconnect board"}
      </Text>
    </Pressable>
  ) : null;
  if (p.action) return <StudioHomeWide action={p.action} data={p} notice={notice} recovery={recovery} />;
  return <StudioHome data={p} notice={notice} recovery={recovery} />;
}
