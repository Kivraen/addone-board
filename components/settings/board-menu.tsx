import { type ComponentRef, type RefObject, useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { HOLDS_A_NAME } from "@/lib/measure";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { MOTION, timing } from "@/lib/motion";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { boardLabels } from "@/lib/owned-boards";
import type { AddOneDevice } from "@/types/addone";

const MENU_WIDTH = 288;
const MARGIN = 16;

/** Floats under the switch in Settings: whose settings to show, each name in full. */
export function BoardMenu({ anchor, boards, currentId, onChoose, onClose }: {
  anchor: RefObject<ComponentRef<typeof View> | null>;
  boards: AddOneDevice[];
  currentId: string;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  const window = useWindowDimensions();
  const reduced = useReducedMotion();
  const labels = boardLabels(boards);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const shown = useSharedValue(0);

  useEffect(() => {
    anchor.current?.measureInWindow((x, y, _width, height) => {
      setPlace({ left: x, top: y + height + 8 });
      shown.value = reduced ? 1 : withTiming(1, timing(MOTION.fade));
    });
  }, [anchor, reduced, shown, window.height, window.width]);

  /** It goes as it came, and only then does what was chosen happen. */
  const isLeaving = useRef(false);
  function leave(then: () => void) {
    if (isLeaving.current) return;
    isLeaving.current = true;
    shown.value = withTiming(0, timing(MOTION.leave, reduced));
    setTimeout(then, reduced ? 0 : MOTION.leave);
  }

  const dimming = useAnimatedStyle(() => ({ opacity: shown.value }));
  const appearing = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ scale: 0.94 + shown.value * 0.06 }] }));

  return (
    <Modal animationType="none" onRequestClose={() => leave(onClose)} statusBarTranslucent transparent visible>
      <Pressable accessibilityLabel="Close the list" accessibilityRole="button" onPress={() => leave(onClose)} style={{ position: "absolute", inset: 0 }}>
        <Animated.View style={[{ flex: 1, backgroundColor: "rgba(0,0,0,0.32)" }, dimming]} />
      </Pressable>
      {place ? (
        <Animated.View
          style={[
            {
              position: "absolute",
              left: place.left,
              top: place.top,
              width: Math.min(MENU_WIDTH, window.width - place.left - MARGIN),
              maxHeight: Math.max(160, window.height - place.top - MARGIN * 2),
              overflow: "hidden",
              borderRadius: 20,
              borderCurve: "continuous",
              borderWidth: 1,
              borderColor: withAlpha(theme.colors.textPrimary, 0.1),
              backgroundColor: "#26282C",
              boxShadow: "0px 16px 40px rgba(0,0,0,0.5)",
              transformOrigin: "top left",
            },
            appearing,
          ]}
        >
          <ScrollView accessibilityRole="radiogroup" bounces={false} contentContainerStyle={{ padding: 6 }}>
            {boards.map((board) => {
              const selected = board.id === currentId;
              return (
                <Press
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  aria-checked={selected}
                  key={board.id}
                  onPress={() => {
                    triggerNavigationHaptic();
                    leave(() => onChoose(board.id));
                  }}
                  style={{
                    minHeight: 46,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    borderRadius: 14,
                    borderCurve: "continuous",
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    backgroundColor: withAlpha(theme.colors.textPrimary, selected ? 0.07 : 0),
                  }}
                >
                  <Text {...HOLDS_A_NAME} numberOfLines={2} style={{ flex: 1, color: theme.colors.textPrimary, fontSize: 16, fontWeight: selected ? "600" : "400", lineHeight: 21, letterSpacing: -0.2 }}>
                    {labels[board.id] ?? board.name}
                  </Text>
                  {selected ? <Icon color={theme.colors.textPrimary} name="check" size={15} weight="semibold" /> : null}
                </Press>
              );
            })}
          </ScrollView>
        </Animated.View>
      ) : null}
    </Modal>
  );
}
