import { Pressable, View } from "react-native";

import { Icon, type IconName } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";

function MoveButton({ disabled, icon, label, onPress }: { disabled: boolean; icon: IconName; label: string; onPress: () => void }) {
  return (
    <Press
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{ alignItems: "center", justifyContent: "center", width: 44, height: 44, opacity: disabled ? 0.3 : 1 }}
    >
      <Icon color={theme.colors.textSecondary} name={icon} size={18} />
    </Press>
  );
}

/** At the end of a row in a `DragList`. */
export function MoveHandle({ index, label, onDragEnd, onDragStart, onMove, total }: { index: number; label: string; onDragEnd: () => void; onDragStart: () => void; onMove: (from: number, to: number) => void; total: number }) {
  // Browsers: the drag list does not follow a mouse, and buttons work from a keyboard.
  if (process.env.EXPO_OS === "web") {
    return (
      <View>
        <MoveButton disabled={index === 0} icon="chevronUp" label={`Move ${label} up`} onPress={() => onMove(index, index - 1)} />
        <MoveButton disabled={index === total - 1} icon="chevronDown" label={`Move ${label} down`} onPress={() => onMove(index, index + 1)} />
      </View>
    );
  }
  return (
    <Pressable
      accessibilityActions={[{ name: "increment", label: "Move up" }, { name: "decrement", label: "Move down" }]}
      accessibilityLabel={`Move ${label}`}
      accessibilityRole="adjustable"
      accessibilityValue={{ text: `${index + 1} of ${total}` }}
      onAccessibilityAction={(event) => {
        const to = event.nativeEvent.actionName === "increment" ? index - 1 : index + 1;
        if (to >= 0 && to < total) onMove(index, to);
      }}
      onPressIn={onDragStart}
      onPressOut={onDragEnd}
      style={{ alignItems: "center", justifyContent: "center", width: 44, height: 44 }}
    >
      <Icon color={theme.colors.textSecondary} name="drag" size={18} />
    </Pressable>
  );
}
