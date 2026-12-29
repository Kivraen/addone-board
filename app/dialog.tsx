import { useNavigation, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import type { AlertButton } from "react-native";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { DialogContent } from "@/components/ui/dialog-content";
import { settleDialog, useDialogStore } from "@/lib/dialog";

// From about this width iOS shows the sheet as a card in the middle, clear of a status bar at the side.
const FLOATING_SHEET_FROM = 600;

/** The native sheet for one question. Opened by DialogHost, never by a link. */
export default function DialogRoute() {
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { height, width } = useWindowDimensions();
  const isFloating = width >= FLOATING_SHEET_FROM;
  const left = isFloating ? 0 : insets.left;
  const right = isFloating ? 0 : insets.right;
  // Keep the question while the sheet slides out.
  const [request] = useState(() => useDialogStore.getState().queue[0] ?? null);
  const chosen = useRef<AlertButton | null>(null);

  useEffect(() => {
    if (!request && router.canGoBack()) router.back();
  }, [request, router]);

  // Runs for a button and for a swipe down alike, once the sheet has left.
  useEffect(
    () => () => {
      if (request) settleDialog(request.id, chosen.current);
    },
    [request],
  );

  // Taken away from outside (a sign-out): the sheet goes too.
  const isTakenAway = useDialogStore((state) => request !== null && !state.queue.some((entry) => entry.id === request.id));
  useEffect(() => {
    if (isTakenAway && navigation.isFocused()) navigation.goBack();
  }, [isTakenAway, navigation]);

  if (!request) return null;
  const close = () => {
    if (navigation.isFocused()) navigation.goBack();
  };
  // With the largest text sizes a long question scrolls, so that its buttons can be reached.
  return (
    <ScrollView alwaysBounceVertical={false} automaticallyAdjustKeyboardInsets={process.env.EXPO_OS === "ios"} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, maxHeight: height * 0.9 }}>
      <View style={{ alignSelf: "center", width: "100%", maxWidth: isFloating ? 560 : undefined, paddingLeft: 24 + left, paddingRight: 24 + right, paddingTop: 32, paddingBottom: Math.max(insets.bottom, 16) + 8 }}>
        <DialogContent
          choose={(button) => {
            chosen.current = button;
            close();
          }}
          close={close}
          request={request}
        />
      </View>
    </ScrollView>
  );
}
