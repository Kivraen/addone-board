import { useRouter } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useReducedMotion } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { ElsewherePicture } from "@/components/art/art-picture";
import { ChooserScreen, type Choice, type ChoiceSection } from "@/components/art/chooser-screen";
import { pieceChoice } from "@/components/art/piece-choice";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { artMembers, artPieces, useArtScene, useBoardArt, useCollection, useDrawings } from "@/hooks/use-board-art";
import { useSwipeBackLock } from "@/hooks/use-swipe-back-lock";
import { useWebUnsavedGuard } from "@/hooks/use-web-unsaved-guard";
import { turnsFrame } from "@/lib/board-art/after-checkin";
import { ART_SECTIONS } from "@/lib/board-art/collection";
import { drawingData, isDrawingId } from "@/lib/board-art/drawing";
import { MIX_DRAWINGS, mixOf, sameMember } from "@/lib/board-art/mix";
import { showDialog } from "@/lib/dialog";
import { artPath } from "@/lib/device-routes";

const ALL = ART_SECTIONS.flatMap(({ pieces }) => pieces);
const FEWEST = 2;

/** Making a collection, or changing it: tap what you like. Saving puts it on the board. */
export function CollectionScreen() {
  const device = useRoutedDevice();
  const router = useRouter();
  const { save } = useBoardArt(device);
  const scene = useArtScene(device);
  const reduced = useReducedMotion();
  const { drawings } = useDrawings();
  const saved = useCollection(device);
  const [atStart] = useState(() => artMembers(saved));
  const [taps, setTaps] = useState(atStart);
  const [leaving, setLeaving] = useState(false);
  // A drawing that arrived from the board meanwhile has its full id now.
  const marked = taps.map((id) => drawings.find((drawing) => sameMember(drawing.id, id))?.id ?? id);
  // In the collection, but drawn on another phone: it stays there and can't be shown here.
  const far = marked.filter((id) => isDrawingId(id) && !drawings.some((drawing) => drawing.id === id)).join();
  const [farAtStart] = useState(far);
  const away = farAtStart ? farAtStart.split(",").filter((id) => !drawings.some((drawing) => sameMember(drawing.id, id))).join() : "";

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(artPath(device.id)));
  const latestGoBack = useRef(goBack);
  latestGoBack.current = goBack;
  const changed = marked.length !== atStart.length || marked.some((id) => !atStart.some((one) => sameMember(one, id)));
  const holds = changed && !leaving;
  usePreventRemove(holds, () => {
    showDialog(saved ? "Discard your changes?" : "Discard this collection?", "What you picked since you opened it will be lost.", [
      { style: "cancel", text: "Keep picking" },
      { onPress: () => setLeaving(true), style: "destructive", text: "Discard" },
    ]);
  });
  useSwipeBackLock(holds);
  // The iPhone's own swipe back would take the page away before it asks. This one leaves it where it is.
  const ask = useCallback(() => latestGoBack.current(), []);
  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .enabled(holds && process.env.EXPO_OS === "ios")
        .activeOffsetX(24)
        .failOffsetX(-12)
        .failOffsetY([-12, 12])
        .onEnd(({ translationX }) => {
          if (translationX > 60) scheduleOnRN(ask);
        }),
    [ask, holds],
  );
  useWebUnsavedGuard(holds, goBack);
  useEffect(() => {
    if (leaving) latestGoBack.current();
  }, [leaving]);

  const sections = useMemo<ChoiceSection[]>(() => {
    const own = (moving: boolean): Choice[] => [
      ...(away ? away.split(",") : []).map((id) => ({ id, name: "A drawing", note: () => "Drawn on another phone", preview: () => scene.after, tile: <ElsewherePicture piece={id} /> })),
      ...drawings.map((drawing) => pieceChoice({ data: drawingData(drawing.lights, drawing.colors), id: drawing.id, name: drawing.name }, device, { moving, reduced })),
    ];
    return [
      ...(away || drawings.length > 0 ? [{ choices: own, id: "own", title: "Yours" }] : []),
      ...ART_SECTIONS.map(({ id, pieces, title }) => ({ choices: (moving: boolean) => pieces.map((piece) => pieceChoice(piece, device, { moving, reduced })), id, title })),
    ];
  }, [away, device, drawings, reduced, scene]);

  // Until the first tap, and after "Clear" or "Pick all": what is marked, or everything there is.
  const markedIds = marked.join();
  const intro = useMemo<Choice>(() => {
    const own = markedIds ? artPieces(mixOf(markedIds.split(","))) : [];
    const shown = (own.length > 0 ? own : ALL).map(({ data }) => data);
    const isKept = saved && markedIds;
    return {
      id: `intro ${markedIds}`,
      name: isKept ? "My collection" : "Tap the pieces you like",
      note: () => (isKept ? "Tap to add or take out" : "A random one of them shows each day"),
      preview: (elapsed) => turnsFrame(shown, elapsed),
      tile: null,
    };
  }, [markedIds, saved]);

  const count = marked.length;
  const tooMany = marked.filter((id) => isDrawingId(id)).length > MIX_DRAWINGS;
  const onlyAway = count > 0 && marked.every((id) => away.split(",").includes(id));
  return (
    <GestureDetector gesture={swipe}>
      <View collapsable={false} style={{ flex: 1 }}>
        <ChooserScreen
          backTo={goBack}
          deviceId={device.id}
          inUse={null}
          onTry={() => Promise.resolve()}
          onUse={() => undefined}
          opensAtTop
          sections={sections}
          several={{
            canSave: count >= FEWEST && !tooMany && !onlyAway && (changed || !saved),
            intro,
            line: tooMany
              ? `Up to ${MIX_DRAWINGS} drawings fit`
              : onlyAway
                ? "Add one that is on this phone"
                : count === 0
                  ? "None picked yet"
                  : count < FEWEST
                    ? "1 picked, add one more"
                    : `${count} picked`,
            marked,
            onSave: () => {
              save({ piece: mixOf(marked), show: "piece" });
              setLeaving(true);
            },
            onToggle: (id) => setTaps(marked.includes(id) ? marked.filter((one) => one !== id) : [...marked, id]),
            side: count > 0 ? { label: "Clear", onPress: () => setTaps([]) } : { label: "Pick all", onPress: () => setTaps(ALL.map(({ id }) => id)) },
          }}
          title={saved ? "My collection" : "New collection"}
          tryState="sample"
        />
      </View>
    </GestureDetector>
  );
}
