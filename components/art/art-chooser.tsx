import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";

import { PieceBoard } from "@/components/art/art-board";
import { ElsewherePicture, DailyPicture, lengthTitle, OffPicture } from "@/components/art/art-picture";
import { ChooserScreen, type Choice, type ChoiceSection } from "@/components/art/chooser-screen";
import { BoardLights } from "@/components/board/board-lights";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { artTitle, pieceFor, useArtScene, useBoardArt, useDrawingFromBoard, useDrawings, useTryOnBoard } from "@/hooks/use-board-art";
import { ART_MINUTES, DAILY_PIECE, pieceFrame, runFrame, startRun, storyOf, type ArtSettings } from "@/lib/board-art/after-checkin";
import { ART_SECTIONS, pieceOfDay, type ArtPicture } from "@/lib/board-art/collection";
import { drawingData } from "@/lib/board-art/drawing";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { withAlpha } from "@/lib/color";
import { drawPath } from "@/lib/device-routes";
import { showMenu, showToast } from "@/lib/dialog";

const usesHour12 = () => new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ?? false;

/** What a tile stands for: the clock, the number of days, the daily piece or one piece. */
function changeFor(id: string): Partial<ArtSettings> {
  if (id === "clock") return { hour12: usesHour12(), show: "clock" };
  if (id === "off") return { show: "off" };
  if (id === "number") return { show: "number" };
  return { piece: id, show: "piece" };
}

function DrawTile() {
  return (
    <View
      style={{
        alignItems: "center",
        aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT,
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.05),
        borderColor: withAlpha(theme.colors.textPrimary, 0.3),
        borderCurve: "continuous",
        borderRadius: 12,
        borderStyle: "dashed",
        borderWidth: 1.5,
        justifyContent: "center",
      }}
    >
      <Icon color={theme.colors.textPrimary} name="edit" size={20} weight="semibold" />
    </View>
  );
}

export function ArtChooser() {
  const device = useRoutedDevice();
  const { done, save, settings } = useBoardArt(device);
  const { demo, reachable, tryOut } = useTryOnBoard(device);
  const scene = useArtScene(device);
  const router = useRouter();
  const { show } = useLocalSearchParams<{ show?: string }>();
  const today = device.logicalToday;
  const { drawings } = useDrawings();
  useDrawingFromBoard(device);
  // What the board holds, when this app can't show it: a drawing from another phone, or earlier art.
  const elsewhere = settings.show === "piece" && settings.piece !== DAILY_PIECE && !pieceFor(settings, today) ? settings.piece : null;
  const elsewhereName = elsewhere && artTitle(settings);
  // One that arrives from the board must not replace what was picked meanwhile.
  const newest = drawings.find(({ fromBoard }) => !fromBoard)?.id ?? null;
  const [newestAtStart] = useState(newest);
  const stays = "Shows after your check-in";
  const newDay = device.nextResetLabel.replace(/^Resets at /, "");

  const sections = useMemo<ChoiceSection[]>(() => {
    const pieceChoice = (piece: ArtPicture, moving: boolean): Choice => ({
      id: piece.id,
      name: piece.name,
      note: () => {
        const story = storyOf(piece.data);
        if (!story) return stays;
        return story === "clock" ? "Follows the time of day, fast in this preview" : `Changes until ${newDay}, fast in this preview`;
      },
      preview: (elapsed) => pieceFrame(piece.data, elapsed),
      tile: <PieceBoard moving={moving} piece={piece} />,
    });
    const live = (id: "clock" | "number", name: string, note: string, moving: boolean): Choice => {
      const run = startRun({ animation: null, data: null, hour12: usesHour12(), minutes: 60, now: 0, show: id, title: name });
      const preview = (elapsed: number, now: number) => (run ? runFrame({ ...run, startedAt: now - elapsed }, scene, now) : scene.habit);
      return { id, name, note: () => note, preview, tile: <BoardLights draw={(now) => preview(5000, now)} moving={moving && id === "clock"} still={Date.now()} /> };
    };
    const daily = pieceOfDay(today);
    return [
      {
        choices: (moving) => [
          { id: "draw", name: "Draw your own", opens: () => router.push(drawPath(device.id)), preview: () => scene.habit, tile: <DrawTile /> },
          ...(elsewhere && elsewhereName
            ? [{ id: elsewhere, name: elsewhereName, none: true, note: () => "Still on your board", preview: () => scene.after, tile: <ElsewherePicture piece={elsewhere} /> }]
            : []),
          ...drawings.map((drawing): Choice => {
            const data = drawingData(drawing.lights, drawing.colors);
            return { ...pieceChoice({ data, id: drawing.id, name: drawing.name }, moving), onEdit: () => router.push(drawPath(device.id, drawing.id)) };
          }),
        ],
        id: "own",
        title: "Yours",
      },
      {
        choices: (moving) => [
          { id: "off", name: "No art", none: true, note: () => "Your days stay on the board", preview: () => scene.after, tile: <OffPicture /> },
          { ...pieceChoice(daily, moving), id: DAILY_PIECE, name: "New every day", tile: <DailyPicture localDate={today} />, note: () => `Today: ${daily.name}` },
          live("clock", "Clock", "The time where your board is", moving),
          live("number", "Days lit", "How many days you’ve lit so far", moving),
        ],
        id: "live",
        title: "Basics",
      },
      ...ART_SECTIONS.map(({ id, pieces, title }) => ({ choices: (moving: boolean) => pieces.map((piece) => pieceChoice(piece, moving)), id, title })),
    ];
  }, [device.id, drawings, elsewhere, elsewhereName, newDay, router, scene, stays, today]);

  const inUse = settings.show === "off" ? "off" : settings.show === "piece" ? settings.piece : settings.show;
  return (
    <ChooserScreen
      action={{
        title: "How long it stays",
        value: lengthTitle(device, settings.minutes),
        onPress: () => showMenu("Art stays", ART_MINUTES.map((minutes) => ({ label: lengthTitle(device, minutes), onPress: () => save({ minutes }) }))),
      }}
      deviceId={device.id}
      inUse={inUse}
      onTry={(id) => tryOut(changeFor(id), null)}
      onUse={(id) => {
        save(changeFor(id));
        if (id === "off") return;
        const name = id === "clock" ? "The clock" : id === "number" ? "Days lit" : sections.flatMap((section) => section.choices(false)).find((choice) => choice.id === id && id !== DAILY_PIECE)?.name ?? "Today’s art";
        showToast(done ? `${name} is on your board now` : `${name} shows once today is done`);
      }}
      opensAtTop // a drawing of your own is never out of sight
      pick={newest === newestAtStart ? null : newest}
      sections={sections}
      start={show ?? inUse ?? "off"}
      title="Art"
      tryState={demo ? "sample" : reachable ? "ready" : "offline"}
    />
  );
}
