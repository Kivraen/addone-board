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
import { theme } from "@/constants/theme";
import { artTitle, pieceFor, useArtNow, useArtRun, useArtScene, useBoardArt, useDrawingFromBoard } from "@/hooks/use-board-art";
import { animationFor, NO_ANIMATION, startRun, storyAt, SURPRISE, type ArtRun } from "@/lib/board-art/after-checkin";
import { CHECKIN_ANIMATIONS } from "@/lib/board-art/checkin-animation";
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
    const animation = animationFor(settings, "day", device.logicalToday);
    return startRun({ ...settings, animation, checkIn: true, data: pieceFor(settings, device.logicalToday)?.data ?? null, now: 0, title: null });
  }, [device.logicalToday, settings]);
  const read = useCallback((elapsed: number) => storyAt(run, scene, elapsed, Date.now()).step, [run, scene]);
  const { startedAt, value: step } = useElapsed(run, read);
  const draw = useCallback((at: number) => storyAt(run, scene, Math.max(0, at - startedAt), at).frame(), [run, scene, startedAt]);
  const part = step === "art" ? "Then your art" : step === "celebration" ? "A celebration" : "You check in";
  return (
    <View style={{ gap: 14 }}>
      <View accessibilityLabel={playing ? `On your board now: ${playing.run.title}` : "Preview of a check-in"} accessibilityRole="image">
        <BoardLights draw={playing?.draw ?? draw} moving={!reduced} still={playing ? Date.now() : startedAt} />
      </View>
      <View style={{ alignItems: "center", flexDirection: "row", gap: 12, justifyContent: playing ? "space-between" : "center", minHeight: 36, paddingHorizontal: 4 }}>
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
  const automatic = settings.day === SURPRISE;
  const celebration = animationFor(settings, "day", device.logicalToday);

  return (
    <DeviceSettingsScaffold board={() => <Preview device={device} now={now} />} device={device} showHeaderApply={false} title="Animations and art">
      {() => (
        <View style={{ gap: 12 }}>
          <ChoiceCard
            detail="At your check-in"
            onPress={() => router.push(celebrationPath(device.id))}
            picture={celebration === null ? <OffPicture /> : automatic ? <AutomaticPicture device={device} /> : <AnimationBoard device={device} id={celebration} moving={false} />}
            title="Celebration"
            value={!celebrates ? "Off" : automatic ? "Automatic" : CHECKIN_ANIMATIONS[settings.day - 1]?.name ?? "Automatic"}
          />
          <ChoiceCard
            detail={settings.show === "off" ? "After your check-in" : lengthTitle(device, settings.minutes)}
            onPress={() => router.push(artPath(device.id))}
            picture={<ArtPictureNow device={device} />}
            title="Art"
            value={settings.show === "off" ? "No art" : artTitle(settings)}
          />
        </View>
      )}
    </DeviceSettingsScaffold>
  );
}
