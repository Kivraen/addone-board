import type { ReactNode } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { BarButton } from "@/components/app/studio-controls";
import { theme } from "@/constants/theme";
import { SECTION_HEADING } from "@/lib/web-a11y";

const IS_IOS = process.env.EXPO_OS === "ios";

/** A long list to choose from: the system's own sheet on iPhone, a card over the page elsewhere. */
export function PickerSheet({ children, onClose, title, visible }: { children: ReactNode; onClose: () => void; title: string; visible: boolean }) {
  const reduced = useReducedMotion();
  return (
    <Modal animationType={reduced ? "none" : IS_IOS ? "slide" : "fade"} onRequestClose={onClose} presentationStyle={IS_IOS ? "pageSheet" : undefined} transparent={!IS_IOS} visible={visible}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: IS_IOS ? theme.colors.bgElevated : "rgba(0,0,0,0.62)", padding: IS_IOS ? 0 : 16 }}>
        {IS_IOS ? null : <Pressable accessibilityLabel="Close" onPress={onClose} style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }} tabIndex={-1} />}
        <View
          style={{
            flex: IS_IOS ? 1 : undefined,
            // Opaque: a see-through card let the page behind show through the list.
            backgroundColor: theme.colors.bgElevated,
            borderRadius: IS_IOS ? 0 : 28,
            gap: 18,
            height: IS_IOS ? undefined : "90%",
            maxHeight: IS_IOS ? undefined : 760,
            maxWidth: IS_IOS ? undefined : 480,
            overflow: "hidden",
            paddingHorizontal: 24,
            paddingTop: 24,
            width: "100%",
          }}
        >
          <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
            <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 24, lineHeight: 29, fontWeight: "600", letterSpacing: -0.6 }}>
              {title}
            </Text>
            <BarButton icon="close" label="Close" onPress={onClose} />
          </View>
          {children}
        </View>
      </View>
    </Modal>
  );
}
