import { useRouter } from "expo-router";
import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { AnimationBoard, useElapsed } from "@/components/art/art-board";
import { ArtPictureNow, AutomaticPicture, lengthTitle, OffPicture } from "@/components/art/art-picture";
import { ChoiceCard } from "@/components/art/choice-card";
import { BoardLights } from "@/components/board/board-lights";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { DeviceSettingsScaffold } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { Said } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { artTitle, pieceFor, useArtNow, useArtRun, useArtScene, useBoardArt, useDrawingFromBoard } from "@/hooks/use-board-art";
import { useSoftChange } from "@/hooks/use-soft-change";
import { animationFor, NO_ANIMATION, startRun, storyAt, SURPRISE, type ArtRun } from "@/lib/board-art/after-checkin";
import { animationOn, CHECKIN_ANIMATIONS } from "@/lib/board-art/checkin-animation";
import { isMix } from "@/lib/board-art/mix";
import { artPath, celebrationPath } from "@/lib/device-routes";
import type { AddOneDevice } from "@/types/addone";

const c = theme.colors;

/** What is on the board now, or else a check-in from start to end, with its part named under it. */
function Preview({ device, now }: { device: AddOneDevice; now: { end: () => void; run: ArtRun | null } }) {
  const { settings } = useBoardArt(device);
  const scene = useArtScene(device);
  const reduced = useReducedMotion();
  const playing = useArtRun(now.run, scene);
  const run = useMemo(() => {
    const animation = animationFor(settings, "day", device.logicalToday, device.artCaps ?? 0, scene.daysLit);
    return startRun({ ...settings, animation, checkIn: true, data: pieceFor(settings, device.logicalToday)?.data ?? null, now: 0, title: null });
  }, [device.artCaps, device.logicalToday, scene.daysLit, settings]);
  const read = useCallback((elapsed: number) => storyAt(run, scene, elapsed, Date.now()).step, [run, scene]);
  const { startedAt, value: step } = useElapsed(run, read);
  const draw = useCallback((at: number) => storyAt(run, scene, Math.max(0, at - startedAt), at).frame(), [run, scene, startedAt]);
  const lights = useSoftChange({ days: scene.habit, draw: playing?.draw ?? draw, quick: !playing, source: playing ? `art ${playing.run.startedAt}` : `preview ${startedAt}` });
  const part = step === "art" ? "Then your art" : step === "celebration" ? "A celebration" : "You check in";
  return (
    <View style={{ gap: 14 }}>
      <View accessibilityLabel={playing ? `On your board now: ${playing.run.title}` : "Preview of a check-in"} accessibilityRole="image">
        <BoardLights changing={lights?.changing} draw={lights?.draw ?? draw} moving={!reduced} still={playing ? Date.now() : startedAt} />
      </View>
      <View style={{ alignItems: "center", flexDirection: "row", gap: 12, justifyContent: playing ? "space-between" : "center", minHeight: 36 }}>
        <Text style={{ color: c.textSecondary, flexShrink: 1, fontSize: 15, lineHeight: 20, letterSpacing: -0.15 }}>
          {playing ? "On your board now" : reduced ? "Your board after a check-in" : part}
        </Text>
        {playing ? <Button compact label="Show my days" onPress={now.end} tone="secondary" /> : null}
      </View>
    </View>
  );
}

export function AfterCheckInScreen() {
  const device = useRoutedDevice();
  const router = useRouter();
  const { settings } = useBoardArt(device);
  const now = useArtNow(device);
  useDrawingFromBoard(device);
  const celebrates = settings.day !== NO_ANIMATION;
  // Also a celebration that the board no longer has, and nothing instead: the list calls it automatic, too.
  const automatic = celebrates && (settings.day === SURPRISE || animationOn(device.artCaps ?? 0, settings.day - 1) === null);
  const celebration = animationFor(settings, "day", device.logicalToday, device.artCaps ?? 0, device.recordedDaysTotal);

  return (
    <DeviceSettingsScaffold board={() => <Preview device={device} now={now} />} device={device} showHeaderApply={false} title="Animations and art">
      {() => (
        <View style={{ gap: 12 }}>
          <ChoiceCard
            detail="At your check-in"
            onPress={() => router.push(celebrationPath(device.id))}
            picture={celebration === null ? <OffPicture /> : automatic ? <AutomaticPicture device={device} /> : <AnimationBoard device={device} id={celebration} moving={false} />}
            title="Celebration"
            value={!celebrates ? "Off" : automatic ? "Automatic" : CHECKIN_ANIMATIONS[celebration ?? 0].name}
          />
          <ChoiceCard
            detail={settings.show === "off" ? "After your check-in" : settings.show === "piece" && isMix(settings.piece) ? "A random one each day" : lengthTitle(device, settings.minutes)}
            onPress={() => router.push(artPath(device.id))}
            picture={<ArtPictureNow device={device} />}
            title="Art"
            value={settings.show === "off" ? "No art" : artTitle(settings)}
          />
          <Said gap={12} of={`art ${device.id}`} side={18} />
        </View>
      )}
    </DeviceSettingsScaffold>
  );
}
