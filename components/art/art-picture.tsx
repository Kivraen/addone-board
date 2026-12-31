import type { ReactNode } from "react";
import { View } from "react-native";

import { AnimationBoard, PieceBoard } from "@/components/art/art-board";
import { BoardLights } from "@/components/board/board-lights";
import { Icon, type IconName } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { artPieces, pieceFor, useArtScene, useBoardArt } from "@/hooks/use-board-art";
import { runFrame, startRun, UNTIL_NEXT_DAY } from "@/lib/board-art/after-checkin";
import { CHECKIN_ANIMATIONS } from "@/lib/board-art/checkin-animation";
import { isDrawingId } from "@/lib/board-art/drawing";
import { isMix } from "@/lib/board-art/mix";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { withAlpha } from "@/lib/color";
import type { AddOneDevice } from "@/types/addone";

/** "until midnight", or the hour this board starts its day. */
const untilText = (device: AddOneDevice) => device.nextResetLabel.replace(/^Resets at /, "until ");

const lengthText = (device: AddOneDevice, minutes: number) => (minutes === UNTIL_NEXT_DAY ? untilText(device) : minutes === 60 ? "for 1 hour" : `for ${minutes} minutes`);
/** The same on its own: "Until midnight". */
export const lengthTitle = (device: AddOneDevice, minutes: number) => lengthText(device, minutes).replace(/^./, (letter) => letter.toUpperCase());

/** No board at all, so that it can't be taken for something that plays. */
function Panel({ icon }: { icon: IconName }) {
  return (
    <View
      style={{
        alignItems: "center",
        aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT,
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.06),
        borderCurve: "continuous",
        borderRadius: 12,
        justifyContent: "center",
      }}
    >
      <Icon color={theme.colors.textSecondary} name={icon} size={26} weight="medium" />
    </View>
  );
}

/** A drawing from another phone, or a piece that is no longer here. */
export const ElsewherePicture = ({ piece }: { piece: string | null }) => <Panel icon={isDrawingId(piece) ? "edit" : "history"} />;
export const OffPicture = () => <Panel icon="off" />;

/** Four small boards: a different one each day. */
export function DifferentEachDay({ children }: { children: ReactNode[] }) {
  return (
    <View style={{ aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT, flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignContent: "space-between" }}>
      {children.slice(0, 4).map((child, index) => (
        <View key={index} style={{ width: "48.5%" }}>
          {child}
        </View>
      ))}
    </View>
  );
}

/** Some of the pieces that take turns. */
export function MixPicture({ piece }: { piece: string | null }) {
  const pieces = artPieces(piece);
  if (pieces.length === 0) return <ElsewherePicture piece={piece} />;
  // Two or three fill the four places crosswise.
  const places = pieces.length === 2 ? [0, 1, 1, 0] : [0, 1, 2, 3 % pieces.length];
  return <DifferentEachDay>{places.map((at, place) => <PieceBoard key={place} moving={false} piece={pieces[at % pieces.length]} />)}</DifferentEachDay>;
}

/** Celebrations of different kinds, one of each look. */
export function AutomaticPicture({ device }: { device: AddOneDevice }) {
  const ids = ["Supernova", "Rocket", "Medal", "Crown"];
  return <DifferentEachDay>{ids.map((name) => <AnimationBoard device={device} id={Math.max(0, CHECKIN_ANIMATIONS.findIndex((one) => one.name === name))} key={name} moving={false} />)}</DifferentEachDay>;
}

/** The art this board is set to, small and still. */
export function ArtPictureNow({ device }: { device: AddOneDevice }) {
  const scene = useArtScene(device);
  const { settings } = useBoardArt(device);
  if (settings.show === "piece" && isMix(settings.piece)) return <MixPicture piece={settings.piece} />;
  const piece = pieceFor(settings, device.logicalToday);
  if (piece) return <PieceBoard moving={false} piece={piece} />;
  if (settings.show === "clock" || settings.show === "number") {
    const run = startRun({ animation: null, data: null, hour12: settings.hour12, minutes: 60, now: 0, show: settings.show, title: null });
    return <BoardLights draw={(now) => (run ? runFrame({ ...run, startedAt: now - 5000 }, scene, now) : scene.habit)} moving={false} still={Date.now()} />;
  }
  if (settings.show === "off") return <OffPicture />;
  return <ElsewherePicture piece={settings.piece} />;
}
