import type { ReactNode } from "react";
import { Text, useWindowDimensions } from "react-native";
import type { PrimaryActionState } from "@/components/ui/primary-action-button";
import type { SimpleBoardStats } from "@/lib/board-stats";
import { Fold } from "@/components/ui/fold";
import { Press } from "@/components/ui/press";
import { StudioHome, StudioHomeWide } from "./studio-home";

export const homeBackground = "#090A0B";

export type HomeDesignProps = {
  trend: number[];
  name: string;
  subtitle: string;
  date: string;
  status: string;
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
  /** All my boards, small, below this one; not there with one board. */
  boards?: ReactNode;
  /** Friends to cheer. `hasPlace`: their line has a place of its own, `top` is the space above it. */
  cheers?: (at: { hasPlace: boolean; top: number }) => ReactNode;
  /** The cheers this board got. */
  cheersBadge?: ReactNode;
  minHeight: number;
  /** The names and the lines under them of all my boards. Without it: only this one's. */
  words?: { details: string[]; name: string }[];
  /** On "Add a board": what is about one board gives way to this button. */
  add?: { label: string; onPress: () => void };
  /** The check-in button on the page itself: a computer, where there is no bar to hold it. */
  action?: ReactNode;
};

export function HomeDesign(p: HomeDesignProps) {
  const { width } = useWindowDimensions();
  const side = p.action ? 0 : Math.round(Math.min(width, 520) * 0.062);
  const notice = (
    <Fold gap={p.action ? 12 : 0}>
      {p.note ? (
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
      ) : null}
    </Fold>
  );
  const recovery = p.recovery ? (
    <Press
      feedback="push"
      onPress={p.onRecovery}
      accessibilityRole="button"
      style={{
        alignItems: "center",
        justifyContent: "center",
        marginHorizontal: side,
        marginTop: p.note ? 12 : 0,
        borderRadius: 16,
        minHeight: 56,
        backgroundColor: "#F9FAFC",
      }}
    >
      <Text style={{ color: homeBackground, fontSize: 17, fontWeight: "600" }}>
        {p.status === "Restoring" ? "View recovery" : "Reconnect board"}
      </Text>
    </Press>
  ) : null;
  if (p.action) return <StudioHomeWide action={p.action} data={p} notice={notice} recovery={recovery} />;
  return <StudioHome data={p} notice={notice} recovery={recovery} />;
}
