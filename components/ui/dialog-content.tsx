import { useEffect, useRef } from "react";
import { type AlertButton, Text, type TextStyle, View, type TextInstance } from "react-native";

import { Button } from "@/components/ui/button";
import { theme } from "@/constants/theme";
import type { DialogRequest } from "@/lib/dialog";
import { SECTION_HEADING } from "@/lib/web-a11y";

// The title takes the focus only so it is read first: a ring around it would look like a field.
const QUIET_FOCUS = process.env.EXPO_OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : null;

export function DialogHeading({ children, largest, message, takesFocus = true }: { children: string; /** The most it grows with the text size, where a name would break. */ largest?: number; message?: string; /** False for a second heading of the same page. */ takesFocus?: boolean }) {
  const title = useRef<TextInstance>(null);
  // In a browser the keyboard starts at the question, not on a button that acts.
  useEffect(() => {
    if (takesFocus && process.env.EXPO_OS === "web") (title.current as unknown as { focus?: (options: object) => void } | null)?.focus?.({ preventScroll: true });
  }, [takesFocus]);
  return (
    <View style={{ gap: 8 }}>
      <Text
        {...SECTION_HEADING} accessibilityRole="header"
        maxFontSizeMultiplier={largest}
        ref={title}
        style={[{ color: theme.colors.textPrimary, fontSize: 24, lineHeight: 29, fontWeight: "600", letterSpacing: -0.6 }, QUIET_FOCUS]}
        {...(process.env.EXPO_OS === "web" ? ({ tabIndex: -1 } as object) : {})}
      >
        {children}
      </Text>
      {message ? <Text style={{ color: theme.colors.textSecondary, fontSize: 16, lineHeight: 23, letterSpacing: -0.1 }}>{message}</Text> : null}
    </View>
  );
}

function toneOf(button: AlertButton, choices: number, index: number) {
  if (button.style === "destructive") return "destructive" as const;
  if (button.style === "cancel" || choices > 2) return "secondary" as const;
  return index === 0 ? ("primary" as const) : ("secondary" as const);
}

/** What a sheet or a browser card shows. The step that closes it is always last. */
export function DialogContent({ choose, close, request }: { choose: (button: AlertButton) => void; close: () => void; request: DialogRequest }) {
  if (request.content) return <>{request.content(close)}</>;
  const choices = request.buttons.filter((button) => button.style !== "cancel");
  const cancel = request.buttons.filter((button) => button.style === "cancel");
  return (
    <View style={{ gap: 24 }}>
      {request.visual}
      <DialogHeading message={request.message}>{request.title}</DialogHeading>
      <View style={{ gap: 10 }}>
        {[...choices, ...cancel].map((button, index) => (
          <Button key={`${button.text}-${index}`} label={button.text ?? "OK"} onPress={() => choose(button)} tone={toneOf(button, choices.length, index)} />
        ))}
      </View>
    </View>
  );
}
