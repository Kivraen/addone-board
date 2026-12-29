import { useEffect, useRef, useState } from "react";
import { type AlertButton, Modal, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { DialogContent } from "@/components/ui/dialog-content";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { returnFocus } from "@/lib/web-focus.web";
import { type DialogRequest, dismissButton, settleDialog, useDialogStore } from "@/lib/dialog";

import { ToastHost } from "./toast-host";

const OPEN_MS = 260;
const CLOSE_MS = 160;

function Overlay({ request }: { request: DialogRequest }) {
  const { height, width } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const sheet = width < 600;
  const shown = useSharedValue(0);
  const [closing, setClosing] = useState(false);
  // With several real choices and no way out offered, the person has to pick one.
  const canDismiss = Boolean(request.content) || dismissButton(request) !== null;

  useEffect(() => {
    shown.value = withTiming(1, { duration: reduced ? 0 : OPEN_MS, easing: Easing.out(Easing.cubic) });
  }, [reduced, shown]);

  const finish = (chosen: AlertButton | null) => {
    if (closing) return;
    setClosing(true);
    shown.value = withTiming(0, { duration: reduced ? 0 : CLOSE_MS, easing: Easing.in(Easing.quad) });
    setTimeout(() => settleDialog(request.id, chosen), reduced ? 0 : CLOSE_MS);
  };
  const dismiss = () => {
    if (canDismiss) finish(null);
  };

  const backdrop = useAnimatedStyle(() => ({ opacity: shown.value }));
  const card = useAnimatedStyle(() =>
    sheet
      ? { transform: [{ translateY: `${(1 - shown.value) * 100}%` }] }
      : { opacity: shown.value, transform: [{ scale: 0.97 + shown.value * 0.03 }] },
  );

  return (
    <Modal animationType="none" onRequestClose={dismiss} transparent visible>
      <View style={{ flex: 1, justifyContent: sheet ? "flex-end" : "center", alignItems: "center" }}>
        <Animated.View style={[{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.62)" }, backdrop]}>
          <Pressable accessible={false} focusable={false} onPress={dismiss} style={{ flex: 1 }} tabIndex={-1} />
        </Animated.View>
        <Animated.View
          accessibilityLabel={request.title}
          accessibilityViewIsModal
          role={request.content ? "dialog" : "alertdialog"}
          style={[
            {
              width: "100%",
              maxWidth: sheet ? undefined : 420,
              maxHeight: height - 48,
              borderRadius: 28,
              borderBottomLeftRadius: sheet ? 0 : 28,
              borderBottomRightRadius: sheet ? 0 : 28,
              borderWidth: 1,
              borderBottomWidth: sheet ? 0 : 1,
              borderColor: theme.colors.borderStrong,
              backgroundColor: theme.colors.bgElevated,
              boxShadow: "0px 24px 80px rgba(0,0,0,0.5)",
              overflow: "hidden",
            },
            card,
          ]}
        >
          {sheet ? (
            <View style={{ alignSelf: "center", width: 36, height: 5, borderRadius: 3, marginTop: 8, backgroundColor: withAlpha(theme.colors.textPrimary, 0.24) }} />
          ) : null}
          <ScrollView contentContainerStyle={{ padding: 24, paddingTop: sheet ? 20 : 26, paddingBottom: sheet ? 20 + bottom : 24 }} style={{ flexGrow: 0 }}>
            <DialogContent choose={finish} close={() => finish(null)} request={request} />
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

export function DialogHost() {
  const request = useDialogStore((state) => state.queue[0]);
  // What was pressed to open it. A question that follows another one keeps the first.
  const opener = useRef<Element | null>(null);
  if (request && !opener.current) opener.current = document.activeElement;
  const asking = Boolean(request);
  useEffect(() => {
    if (asking) return;
    const pressed = opener.current;
    opener.current = null;
    // After the closed one has left the page, and only if its answer didn't lead somewhere else.
    const timer = setTimeout(() => returnFocus(pressed), 50);
    return () => clearTimeout(timer);
  }, [asking]);
  return (
    <>
      {request ? <Overlay key={request.id} request={request} /> : null}
      <ToastHost />
    </>
  );
}
