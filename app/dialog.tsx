import { useNavigation, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import type { AlertButton } from "react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { DialogContent } from "@/components/ui/dialog-content";
import { settleDialog, useDialogStore } from "@/lib/dialog";

/** The native sheet for one question. Opened by DialogHost, never by a link. */
export default function DialogRoute() {
  const router = useRouter();
  const navigation = useNavigation();
  const { bottom } = useSafeAreaInsets();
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
  return (
    <View style={{ paddingHorizontal: 24, paddingTop: 32, paddingBottom: Math.max(bottom, 16) + 8 }}>
      <DialogContent
        choose={(button) => {
          chosen.current = button;
          close();
        }}
        close={close}
        request={request}
      />
    </View>
  );
}
