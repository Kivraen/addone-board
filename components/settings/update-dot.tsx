import { View } from "react-native";

import { useAccent } from "@/hooks/use-accent";

/** Beside a row's words: something new waits. */
export function UpdateDot() {
  const accent = useAccent();
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: accent }} />;
}
