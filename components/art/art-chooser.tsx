import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { ElsewherePicture, lengthTitle, MixPicture, OffPicture } from "@/components/art/art-picture";
import { ChooserScreen, type Choice, type ChoiceSection } from "@/components/art/chooser-screen";
import { pieceChoice } from "@/components/art/piece-choice";
import { BoardLights } from "@/components/board/board-lights";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { artMembers, artPieces, artTitle, useCollection, pieceFor, useArtScene, useBoardArt, useDrawingFromBoard, useDrawings, useTryOnBoard } from "@/hooks/use-board-art";
import { ART_MINUTES, runFrame, startRun, turnsFrame, type ArtSettings } from "@/lib/board-art/after-checkin";
import { ART_SECTIONS, earlierName } from "@/lib/board-art/collection";
import { drawingData } from "@/lib/board-art/drawing";
import { isMix } from "@/lib/board-art/mix";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { withAlpha } from "@/lib/color";
import { collectionPath, drawPath } from "@/lib/device-routes";
import { showMenu } from "@/lib/dialog";
import { useBoardArtStore } from "@/store/board-art-store";

const usesHour12 = () => new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ?? false;

/** What a tile stands for: the clock, the number of days, or one piece. */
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

/** Four places still empty. */
function NewCollectionTile() {
  const line = { borderColor: withAlpha(theme.colors.textPrimary, 0.3), borderCurve: "continuous", borderRadius: 7, borderStyle: "dashed", borderWidth: 1.5 } as const;
  return (
    <View style={{ aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }}>
      <View style={{ flex: 1, gap: 4 }}>
        {[0, 1].map((row) => (
          <View key={row} style={{ flex: 1, flexDirection: "row", gap: 4 }}>
            {[0, 1].map((place) => (
              <View key={place} style={{ ...line, alignItems: "center", backgroundColor: withAlpha(theme.colors.textPrimary, 0.05), flex: 1, justifyContent: "center" }}>
                {row + place === 0 ? <Icon color={theme.colors.textPrimary} name="add" size={14} weight="semibold" /> : null}
              </View>
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

/** Its place among the choices; on the board it goes by its pieces. */
const COLLECTION = "collection";

export function ArtChooser() {
  const device = useRoutedDevice();
  const { save, settings } = useBoardArt(device);
  const { demo, reachable, tryOut } = useTryOnBoard(device);
  const scene = useArtScene(device);
  const router = useRouter();
  const { show } = useLocalSearchParams<{ show?: string }>();
  const today = device.logicalToday;
  const { drawings } = useDrawings();
  useDrawingFromBoard(device);
  // One that arrives from the board must not replace what was picked meanwhile.
  const newest = drawings.find(({ fromBoard }) => !fromBoard)?.id ?? null;
  const collection = useCollection(device);
  const hasCollection = isMix(settings.piece) && collection !== null;
  // What the board holds, when this app can't show it: a drawing from another phone or a deleted one, or earlier art.
  const elsewhere = settings.show === "piece" && !hasCollection && !pieceFor(settings, today) ? settings.piece : null;
  const elsewhereName = elsewhere && (earlierName(elsewhere) ?? artTitle(settings));
  const made = useBoardArtStore((state) => state.collections);
  // A new drawing, or a collection just saved, is the one in sight on coming back.
  const [seen, setSeen] = useState({ made, newest });
  const [pick, setPick] = useState<{ id: string } | null>(null);
  if (seen.newest !== newest || seen.made !== made) {
    setSeen({ made, newest });
    if (seen.newest !== newest && newest) setPick({ id: newest });
    else if (seen.made !== made && isMix(settings.piece)) setPick({ id: COLLECTION });
  }
  const reduced = useReducedMotion();

  const sections = useMemo<ChoiceSection[]>(() => {
    const live = (id: "clock" | "number", name: string, note: string, moving: boolean): Choice => {
      const run = startRun({ animation: null, data: null, hour12: usesHour12(), minutes: 60, now: 0, show: id, title: name });
      const preview = (elapsed: number, now: number) => (run ? runFrame({ ...run, startedAt: now - elapsed }, scene, now) : scene.habit);
      return { id, name, note: () => note, preview, tile: <BoardLights draw={(now) => preview(5000, now)} moving={moving && id === "clock"} still={Date.now()} /> };
    };
    const turns = artPieces(collection).map(({ data }) => data);
    const count = artMembers(collection).length;
    return [
      {
        choices: (moving) => [
          { id: "draw", name: "Draw your own", opens: () => router.push(drawPath(device.id)), preview: () => scene.habit, tile: <DrawTile /> },
          collection
            ? {
                id: COLLECTION,
                name: "My collection",
                note: () => (count === 1 ? "1 piece, the same each day" : `${count} pieces, a random one each day`),
                onEdit: () => router.push(collectionPath(device.id)),
                preview: (elapsed) => turnsFrame(turns, elapsed),
                tile: <MixPicture piece={collection} />,
              }
            : { id: "new-collection", name: "Create collection", opens: () => router.push(collectionPath(device.id)), preview: () => scene.habit, tile: <NewCollectionTile /> },
          ...(elsewhere && elsewhereName
            ? [{ id: elsewhere, name: elsewhereName, none: true, note: () => "Still on your board", preview: () => scene.after, tile: <ElsewherePicture piece={elsewhere} /> }]
            : []),
          ...drawings.map((drawing): Choice => {
            const data = drawingData(drawing.lights, drawing.colors);
            return { ...pieceChoice({ data, id: drawing.id, name: drawing.name }, device, { moving, reduced }), onEdit: () => router.push(drawPath(device.id, drawing.id)) };
          }),
        ],
        id: "own",
        title: "Yours",
      },
      {
        choices: (moving) => [
          { id: "off", name: "No art", none: true, note: () => "Your days stay on the board", preview: () => scene.after, tile: <OffPicture /> },
          live("clock", "Clock", "The time where your board is", moving),
          live("number", "Days lit", "How many days you’ve lit so far", moving),
        ],
        id: "live",
        title: "Basics",
      },
      ...ART_SECTIONS.map(({ id, pieces, title }) => ({ choices: (moving: boolean) => pieces.map((piece) => pieceChoice(piece, device, { moving, reduced })), id, title })),
    ];
  }, [collection, device, drawings, elsewhere, elsewhereName, reduced, router, scene]);

  const inUse = settings.show !== "piece" ? settings.show : hasCollection ? COLLECTION : settings.piece;
  const change = (id: string): Partial<ArtSettings> => (id === COLLECTION ? { piece: collection, show: "piece" } : changeFor(id));
  return (
    <ChooserScreen
      action={{
        title: "How long it stays",
        value: lengthTitle(device, settings.minutes),
        onPress: () => showMenu("Art stays", ART_MINUTES.map((minutes) => ({ label: lengthTitle(device, minutes), onPress: () => save({ minutes }) }))),
      }}
      deviceId={device.id}
      inUse={inUse}
      onTry={(id) => tryOut(change(id), null)}
      onUse={(id) => save(change(id))} // the page behind this one shows it
      opensAtTop // a drawing of your own is never out of sight
      pick={pick}
      sections={sections}
      start={show ?? inUse ?? "off"}
      title="Art"
      tryState={demo ? "sample" : reachable ? "ready" : "offline"}
    />
  );
}
