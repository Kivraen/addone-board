import { type ComponentRef, Fragment, type RefObject, useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { Icon, type IconName } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { HOLDS_A_NAME } from "@/lib/measure";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { MOTION, timing } from "@/lib/motion";
import { triggerNavigationHaptic } from "@/lib/haptics";

const MARGIN = 16;
const ROW = 46;
const LINE = 13;
/** Larger, a word no longer fits on a line of so narrow a list. */
const LARGEST = 1.6;
/** At least so high, whatever room there is. */
const LEAST = 160;

export interface MenuChoice {
  /** For something that isn't a choice but opens a page or does something. Among choices a line stands above it. */
  icon?: IconName;
  id: string;
  label: string;
}

/**
 * Floats under what was tapped: one of a few choices, each in full, or without `currentId` a list of actions, their
 * symbols in front. `end`: it hangs from the right edge of that. Near the end of the screen it stands above.
 */
export function FloatingMenu({ anchor, choices, currentId, end = false, onChoose, onClose, wide = 288 }: {
  anchor: RefObject<ComponentRef<typeof View> | null>;
  choices: MenuChoice[];
  currentId?: string;
  onChoose: (id: string) => void;
  end?: boolean;
  onClose: () => void;
  wide?: number;
}) {
  const window = useWindowDimensions();
  const reduced = useReducedMotion();
  const isActions = currentId === undefined;
  const [place, setPlace] = useState<{ above?: number; left: number; top: number } | null>(null);
  const larger = Math.min(LARGEST, Math.max(1, window.fontScale));
  const needed = choices.length * (ROW + 21 * (larger - 1) + (isActions && larger > 1.25 ? 21 * larger : 0)) + choices.filter(({ icon }) => icon && !isActions).length * LINE + 14;
  const shown = useSharedValue(0);

  useEffect(() => {
    anchor.current?.measureInWindow((x, y, width, height) => {
      const top = y + height + 8;
      const isAbove = top + needed > window.height - MARGIN * 2 && y - 8 - needed > MARGIN * 2;
      setPlace({
        above: isAbove ? window.height - y + 8 : undefined,
        left: end ? Math.max(MARGIN, x + width - wide) : x,
        // Under a row as high as the screen it would run off the end.
        top: Math.min(top, window.height - MARGIN * 2 - Math.min(needed, LEAST)),
      });
      shown.value = reduced ? 1 : withTiming(1, timing(MOTION.fade));
    });
  }, [anchor, end, needed, reduced, shown, wide, window.height, window.width]);

  /** It goes as it came, and only then does what was chosen happen. */
  const isLeaving = useRef(false);
  const [isGone, setIsGone] = useState(false);
  const after = useRef<(() => void) | null>(null);
  const finish = () => {
    const then = after.current;
    after.current = null;
    then?.();
  };
  function leave(then: () => void) {
    if (isLeaving.current) return;
    isLeaving.current = true;
    after.current = then;
    shown.value = withTiming(0, timing(MOTION.leave, reduced));
    setTimeout(
      () => {
        if (process.env.EXPO_OS !== "ios") return finish();
        // iOS shows no question while this one is still being taken away. It says when that is done.
        setIsGone(true);
        setTimeout(finish, 450);
      },
      reduced ? 0 : MOTION.leave,
    );
  }

  const dimming = useAnimatedStyle(() => ({ opacity: shown.value }));
  const appearing = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ scale: 0.94 + shown.value * 0.06 }] }));

  return (
    <Modal animationType="none" onDismiss={finish} onRequestClose={() => leave(onClose)} statusBarTranslucent transparent visible={!isGone}>
      <Pressable accessibilityLabel="Close the list" accessibilityRole="button" onPress={() => leave(onClose)} style={{ position: "absolute", inset: 0 }}>
        <Animated.View style={[{ flex: 1, backgroundColor: "rgba(0,0,0,0.32)" }, dimming]} />
      </Pressable>
      {place ? (
        <Animated.View
          style={[
            {
              position: "absolute",
              left: place.left,
              ...(place.above === undefined ? { top: place.top } : { bottom: place.above }),
              width: Math.min(wide, window.width - place.left - MARGIN),
              maxHeight: Math.max(LEAST, place.above === undefined ? window.height - place.top - MARGIN * 2 : needed),
              overflow: "hidden",
              borderRadius: 20,
              borderCurve: "continuous",
              borderWidth: 1,
              borderColor: withAlpha(theme.colors.textPrimary, 0.1),
              backgroundColor: "#26282C",
              boxShadow: "0px 16px 40px rgba(0,0,0,0.5)",
              transformOrigin: `${place.above === undefined ? "top" : "bottom"} ${end ? "right" : "left"}`,
            },
            appearing,
          ]}
        >
          <ScrollView accessibilityRole={isActions ? "menu" : "radiogroup"} bounces={false} contentContainerStyle={{ padding: 6 }}>
            {choices.map(({ icon, id, label }) => {
              const selected = !isActions && id === currentId;
              return (
                <Fragment key={id}>
                {icon && !isActions ? <View style={{ height: 1, marginHorizontal: 12, marginVertical: 6, backgroundColor: withAlpha(theme.colors.textPrimary, 0.1) }} /> : null}
                <Press
                  {...(icon ? { accessibilityRole: isActions ? ("menuitem" as const) : ("button" as const) } : { accessibilityRole: "radio" as const, accessibilityState: { checked: selected }, "aria-checked": selected })}
                  // Without it the symbol's name is read too.
                  accessibilityLabel={label}
                  onPress={() => {
                    triggerNavigationHaptic();
                    leave(() => onChoose(id));
                  }}
                  style={{
                    minHeight: ROW,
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
                  {isActions && icon ? <View style={{ width: 20, alignItems: "center" }}><Icon color={theme.colors.textSecondary} name={icon} size={17} /></View> : null}
                  <Text {...HOLDS_A_NAME} maxFontSizeMultiplier={LARGEST} numberOfLines={2} style={{ flex: 1, color: theme.colors.textPrimary, fontSize: 16, fontWeight: selected ? "600" : "400", lineHeight: 21, letterSpacing: -0.2 }}>
                    {label}
                  </Text>
                  {selected ? <Icon color={theme.colors.textPrimary} name="check" size={15} weight="semibold" /> : icon && !isActions ? <Icon color={theme.colors.textSecondary} name={icon} size={16} /> : null}
                </Press>
                </Fragment>
              );
            })}
          </ScrollView>
        </Animated.View>
      ) : null}
    </Modal>
  );
}
