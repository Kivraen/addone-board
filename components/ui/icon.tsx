import Ionicons from "@expo/vector-icons/Ionicons";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { type ColorValue, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

type Glyph = keyof typeof Ionicons.glyphMap;

/** One name per meaning: Apple's own symbol on iPhone, the closest outline icon elsewhere. */
const ICONS = {
  add: ["plus", "add"],
  alert: ["exclamationmark.circle", "alert-circle-outline"],
  back: ["chevron.backward", "chevron-back"],
  bell: ["bell", "notifications-outline"],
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
  viewLarge: ["rectangle.grid.1x2", "tablet-landscape-outline"],
  viewSmall: ["square.grid.2x2", "grid-outline"],
  following: ["person.fill.checkmark", "person"],
  grid: ["square.grid.3x3", "grid-outline"],
  home: ["house", "home-outline"],
  homeFill: ["house.fill", "home"],
  history: ["clock.arrow.circlepath", "time-outline"],
  info: ["info.circle", "information-circle-outline"],
  link: ["link", "link-outline"],
  mail: ["envelope", "mail-outline"],
  minus: ["minus", "remove"],
  more: ["ellipsis", "ellipsis-horizontal"],
  off: ["nosign", "ban-outline"],
  offline: ["wifi.slash", "cloud-offline-outline"],
  pause: ["pause.circle", "pause-circle-outline"],
  people: ["person.2", "people-outline"],
  peopleFill: ["person.2.fill", "people"],
  person: ["person", "person-outline"],
  personFill: ["person.fill", "person"],
  photos: ["photo.on.rectangle", "images-outline"],
  plug: ["powerplug", "flash-outline"],
  remove: ["person.badge.minus", "person-remove-outline"],
  search: ["magnifyingglass", "search"],
  settings: ["gearshape", "settings-outline"],
  share: ["square.and.arrow.up", "share-outline"],
  shield: ["checkmark.shield", "shield-checkmark-outline"],
  sort: ["arrow.up.arrow.down", "swap-vertical-outline"],
  trash: ["trash", "trash-outline"],
  undo: ["arrow.uturn.backward", "arrow-undo"],
  update: ["arrow.down", "arrow-down"],
  wait: ["hourglass", "hourglass-outline"],
  wifi: ["wifi", "wifi-outline"],
} as const satisfies Record<string, readonly [SFSymbol, Glyph]>;

/** Ionicons has no crossed Wi-Fi sign. */
function WifiOff({ color, size }: { color: string; size: number }) {
  return (
    <Svg fill="none" height={size} stroke={color} strokeLinecap="round" strokeWidth={2} viewBox="0 0 24 24" width={size}>
      <Path d="M3 3l18 18M8.5 15.4a5 5 0 0 1 6.2-.6M5 11.8a10 10 0 0 1 5-2.7M13.6 9a10 10 0 0 1 5.4 2.8M1.6 8.3a15 15 0 0 1 4.6-3M9.8 4.2a15 15 0 0 1 12.6 4.1" />
      <Circle cx={12} cy={19} fill={color} r={0.7} />
    </Svg>
  );
}

/** Nor a person with a check. */
function PersonCheck({ color, size }: { color: string; size: number }) {
  return (
    <Svg fill="none" height={size} viewBox="0 0 24 24" width={size}>
      <Circle cx={9} cy={7.4} fill={color} r={4.1} />
      <Path d="M1.6 19.4c0-3.7 3.3-6 7.4-6s7.4 2.3 7.4 6c0 .7-.5 1.1-1.2 1.1H2.8c-.7 0-1.2-.4-1.2-1.1z" fill={color} />
      <Path d="M16.3 9.6l2.3 2.4 4.2-4.9" stroke={color} strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.1} />
    </Svg>
  );
}

export type IconName = keyof typeof ICONS;

/** Apple's symbol for it, for what the system draws itself. */
export const iconSymbol = (name: IconName): SFSymbol => ICONS[name][0];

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
  if (props.name === "offline") return <WifiOff color={props.color as string} size={Math.round(size * 1.08)} />;
  if (props.name === "following") return <PersonCheck color={props.color as string} size={Math.round(size * 1.08)} />;
  const side = Math.round(size * 1.08);
  // The icon font arrives after the page and is nothing until then: its place is kept, so no text moves.
  return (
    <View style={{ minHeight: side, minWidth: side }}>
      <Ionicons color={props.color as string} name={glyph} size={side} />
    </View>
  );
}
