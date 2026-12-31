import type { ReactNode } from "react";
import { Text, useWindowDimensions } from "react-native";
import type { PrimaryActionState } from "@/components/ui/primary-action-button";
import type { SimpleBoardStats } from "@/lib/board-stats";
import { Press } from "@/components/ui/press";
import { homeBackground } from "@/constants/home-background";
import { useReadableNote } from "./home-note";
import { StudioHome, StudioHomeWide } from "./studio-home";

export type HomeDesignProps = {
  /** Whose page it is: two boards can have the same habit name. */
  boardId: string;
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
  /** Today as it shows and as `count` counts it, also while it is being saved. */
  isDone: boolean;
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
  /** The cheers this board got. */
  cheersBadge?: ReactNode;
  minHeight: number;
  /** About how high "Friends this week" is, below my page. 0 without anybody. */
  friends?: number;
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
  const note = useReadableNote(p.note ? { isError: p.error, text: p.note } : null, p.boardId);
  const recovery = p.recovery ? (
    <Press
      feedback="push"
      onPress={p.onRecovery}
      accessibilityRole="button"
      style={{
        alignItems: "center",
        justifyContent: "center",
        marginHorizontal: side,
        borderRadius: 16,
        minHeight: 56,
        paddingHorizontal: 16,
        backgroundColor: "#F9FAFC",
      }}
    >
      <Text style={{ color: homeBackground, fontSize: 17, fontWeight: "600", textAlign: "center" }}>
        {p.status === "Restoring" ? "View recovery" : "Reconnect board"}
      </Text>
    </Press>
  ) : null;
  if (p.action) return <StudioHomeWide action={p.action} data={p} note={note} recovery={recovery} />;
  return <StudioHome data={p} note={note} recovery={recovery} />;
}
