import { Switch } from "react-native";

import { theme } from "@/constants/theme";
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
  return (
    <Switch
      accessibilityLabel={label}
      disabled={disabled}
      ios_backgroundColor={withAlpha(theme.colors.textPrimary, 0.16)}
      onValueChange={onChange}
      thumbColor="#FFFFFF"
      trackColor={{ false: withAlpha(theme.colors.textPrimary, 0.16), true: theme.colors.accentSuccess }}
      value={value}
    />
  );
}
