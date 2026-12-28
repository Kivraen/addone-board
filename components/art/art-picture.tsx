import type { ReactNode } from "react";
import { View } from "react-native";

import { AnimationBoard, PieceBoard } from "@/components/art/art-board";
import { BoardLights } from "@/components/board/board-lights";
import { Icon, type IconName } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { pieceFor, useArtScene, useBoardArt } from "@/hooks/use-board-art";
import { runFrame, startRun, UNTIL_NEXT_DAY, DAILY_PIECE } from "@/lib/board-art/after-checkin";
import { CHECKIN_ANIMATIONS } from "@/lib/board-art/checkin-animation";
import { pieceOfDay } from "@/lib/board-art/collection";
import { isDrawingId } from "@/lib/board-art/drawing";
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

const DAY_MS = 86_400_000;
/** The daily pieces from today on. */
export function DailyPicture({ localDate }: { localDate: string }) {
  const pieces = [0, 1, 2, 3].map((days) => pieceOfDay(new Date(Date.parse(`${localDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)));
  return <DifferentEachDay>{pieces.map((piece) => <PieceBoard key={piece.id} moving={false} piece={piece} />)}</DifferentEachDay>;
}

/** Celebrations of different kinds, one of each look. */
export function AutomaticPicture({ device }: { device: AddOneDevice }) {
  const ids = ["Supernova", "Rocket", "Medal", "On fire"];
  return <DifferentEachDay>{ids.map((name) => <AnimationBoard device={device} id={Math.max(0, CHECKIN_ANIMATIONS.findIndex((one) => one.name === name))} key={name} moving={false} />)}</DifferentEachDay>;
}

/** The art this board is set to, small and still. */
export function ArtPictureNow({ device }: { device: AddOneDevice }) {
  const scene = useArtScene(device);
  const { settings } = useBoardArt(device);
  if (settings.show === "piece" && settings.piece === DAILY_PIECE) return <DailyPicture localDate={device.logicalToday} />;
  const piece = pieceFor(settings, device.logicalToday);
  if (piece) return <PieceBoard moving={false} piece={piece} />;
  if (settings.show === "clock" || settings.show === "number") {
    const run = startRun({ animation: null, data: null, hour12: settings.hour12, minutes: 60, now: 0, show: settings.show, title: null });
    return <BoardLights draw={(now) => (run ? runFrame({ ...run, startedAt: now - 5000 }, scene, now) : scene.habit)} moving={false} still={Date.now()} />;
  }
  if (settings.show === "off") return <OffPicture />;
  return <ElsewherePicture piece={settings.piece} />;
}
