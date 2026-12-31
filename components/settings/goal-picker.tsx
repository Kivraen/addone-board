import { Text, View } from "react-native";

import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import type { BoardMode } from "@/types/addone";

import { SettingsGroup, SettingsRow, SettingsSwitchRow } from "./device-settings-scaffold";

const DAYS = [1, 2, 3, 4, 5, 6, 7];

/** One to seven days a week. */
export function DayCountPicker({ disabled, onChange, value }: { disabled?: boolean; onChange: (days: number) => void; value: number | null }) {
  return (
    <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: 6 }}>
      {DAYS.map((day) => {
        const selected = day === value;
        return (
          <Press
            accessibilityLabel={day === 1 ? "1 day a week" : `${day} days a week`}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, disabled }}
            aria-checked={selected}
            disabled={disabled}
            key={day}
            onPress={() => onChange(day)}
            feedback="push"
            style={{
              flex: 1,
              height: 44,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 12,
              borderCurve: "continuous",
              backgroundColor: selected ? theme.colors.control : withAlpha(theme.colors.textPrimary, 0.08),
              opacity: disabled ? 0.45 : 1,
            }}
          >
            <Text maxFontSizeMultiplier={1.6} style={{ color: selected ? theme.colors.textInverse : theme.colors.textPrimary, fontSize: 17, fontWeight: selected ? "600" : "500", fontVariant: ["tabular-nums"] }}>{day}</Text>
          </Press>
        );
      })}
    </View>
  );
}

/** How many days a week count as a good week, or no goal at all. */
export function GoalPicker({
  canUseSimple,
  disabled,
  footer,
  mode,
  onChange,
  target,
}: {
  /** The board's firmware can go without a goal. */
  canUseSimple: boolean;
  disabled?: boolean;
  footer?: string;
  mode: BoardMode;
  onChange: (value: { mode: BoardMode; target: number }) => void;
  target: number;
}) {
  const hasGoal = mode === "goal";
  return (
    <SettingsGroup footer={canUseSimple ? footer : "Update the board to track without a goal."} title="Goal">
      <View style={{ gap: 4, paddingBottom: 18 }}>
        <SettingsRow title="Days a week" value={hasGoal ? String(target) : "No goal"} />
        <DayCountPicker disabled={disabled} onChange={(day) => onChange({ mode: "goal", target: day })} value={hasGoal ? target : null} />
      </View>
      <SettingsSwitchRow
        detail="Only your days are shown."
        disabled={disabled || !canUseSimple}
        onChange={(none) => onChange({ mode: none ? "simple" : "goal", target })}
        title="No goal"
        value={!hasGoal}
      />
    </SettingsGroup>
  );
}
