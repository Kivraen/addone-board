import { useEffect, useState } from "react";
import { Switch } from "react-native";

import { theme } from "@/constants/theme";
import { useAccent } from "@/hooks/use-accent";
import { onAccent } from "@/lib/accent";
import { withAlpha } from "@/lib/color";

export interface ToggleProps {
  disabled?: boolean;
  /** What a screen reader calls it. */
  label: string;
  onChange: (value: boolean) => void;
  value: boolean;
}

/** On or off: the system's own switch. */
export function Toggle({ disabled, label, onChange, value }: ToggleProps) {
  const accent = useAccent();
  // iOS drops the color of the knob when the switch is on from the start: it is given a moment later. One frame is too early.
  const [isThere, setIsThere] = useState(process.env.EXPO_OS !== "ios");
  useEffect(() => {
    if (process.env.EXPO_OS !== "ios") return;
    const timer = setTimeout(() => setIsThere(true), 120);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Switch
      accessibilityLabel={label}
      disabled={disabled}
      ios_backgroundColor={withAlpha(theme.colors.textPrimary, 0.16)}
      onValueChange={onChange}
      // React Native puts it at the top of a row otherwise.
      style={{ alignSelf: "center" }}
      thumbColor={value && isThere ? onAccent(accent) : "#FFFFFF"}
      trackColor={{ false: withAlpha(theme.colors.textPrimary, 0.16), true: accent }}
      value={value}
    />
  );
}
