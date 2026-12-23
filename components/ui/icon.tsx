import { Ionicons } from "@expo/vector-icons";
import { SymbolView, type SFSymbol } from "expo-symbols";
import type { ColorValue } from "react-native";

type Glyph = keyof typeof Ionicons.glyphMap;

/** One name per meaning: Apple's own symbol on iPhone, the closest outline icon elsewhere. */
const ICONS = {
  add: ["plus", "add"],
  alert: ["exclamationmark.circle", "alert-circle-outline"],
  back: ["chevron.backward", "chevron-back"],
  block: ["hand.raised", "hand-left-outline"],
  camera: ["camera", "camera-outline"],
  chat: ["bubble.left", "chatbubble-outline"],
  check: ["checkmark", "checkmark"],
  checkCircle: ["checkmark.circle", "checkmark-circle-outline"],
  chevron: ["chevron.forward", "chevron-forward"],
  chevronDown: ["chevron.down", "chevron-down"],
  chevronUp: ["chevron.up", "chevron-up"],
  clear: ["xmark.circle.fill", "close-circle"],
  close: ["xmark", "close"],
  document: ["doc.text", "document-text-outline"],
  drag: ["line.3.horizontal", "reorder-three-outline"],
  edit: ["pencil", "pencil-outline"],
  exit: ["rectangle.portrait.and.arrow.right", "log-out-outline"],
  eye: ["eye", "eye-outline"],
  eyeOff: ["eye.slash", "eye-off-outline"],
  flag: ["flag", "flag-outline"],
  grid: ["square.grid.3x3", "grid-outline"],
  home: ["house", "home-outline"],
  homeFill: ["house.fill", "home"],
  history: ["clock.arrow.circlepath", "time-outline"],
  info: ["info.circle", "information-circle-outline"],
  link: ["link", "link-outline"],
  mail: ["envelope", "mail-outline"],
  more: ["ellipsis", "ellipsis-horizontal"],
  offline: ["wifi.slash", "cloud-offline-outline"],
  pause: ["pause.circle", "pause-circle-outline"],
  people: ["person.2", "people-outline"],
  peopleFill: ["person.2.fill", "people"],
  person: ["person", "person-outline"],
  personFill: ["person.fill", "person"],
  photos: ["photo.on.rectangle", "images-outline"],
  remove: ["person.badge.minus", "person-remove-outline"],
  search: ["magnifyingglass", "search"],
  settings: ["gearshape", "settings-outline"],
  share: ["square.and.arrow.up", "share-outline"],
  shield: ["checkmark.shield", "shield-checkmark-outline"],
  sort: ["arrow.up.arrow.down", "swap-vertical-outline"],
  trash: ["trash", "trash-outline"],
  undo: ["arrow.uturn.backward", "arrow-undo"],
  wait: ["hourglass", "hourglass-outline"],
} as const satisfies Record<string, readonly [SFSymbol, Glyph]>;

export type IconName = keyof typeof ICONS;

export function Icon(props: { color: ColorValue; name: IconName; size?: number; weight?: "regular" | "medium" | "semibold" }) {
  const size = props.size ?? 20;
  const [symbol, glyph] = ICONS[props.name];
  if (process.env.EXPO_OS === "ios") {
    return (
      <SymbolView
        name={symbol}
        resizeMode="center"
        size={size}
        style={{ width: Math.round(size * 1.3), height: Math.round(size * 1.3) }}
        tintColor={props.color}
        weight={props.weight ?? "medium"}
      />
    );
  }
  return <Ionicons color={props.color as string} name={glyph} size={Math.round(size * 1.08)} />;
}
