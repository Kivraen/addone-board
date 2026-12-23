import { Asset } from "expo-asset";

// Generated portraits of invented people (assets/sample-people), part of the
// app itself: the sample data loads nothing from other hosts and shows nobody
// real. People without an entry keep their initials.
const PORTRAITS: Record<string, number> = {
  "demo-morgan": require("../../assets/sample-people/morgan.jpg"),
  "demo-jordan": require("../../assets/sample-people/jordan.jpg"),
  "demo-emily": require("../../assets/sample-people/emily.jpg"),
  "demo-sam": require("../../assets/sample-people/sam.jpg"),
  "demo-leo": require("../../assets/sample-people/leo.jpg"),
  "demo-ines": require("../../assets/sample-people/ines.jpg"),
  "demo-priya": require("../../assets/sample-people/priya.jpg"),
  "demo-nora": require("../../assets/sample-people/nora.jpg"),
};

export function demoAvatarUrl(userId: string): string | null {
  const portrait = PORTRAITS[userId];
  return portrait ? Asset.fromModule(portrait).uri : null;
}
