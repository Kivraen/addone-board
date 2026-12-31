import { useMemo } from "react";

import { AnimationBoard } from "@/components/art/art-board";
import { ChooserScreen, type Choice, type ChoiceSection } from "@/components/art/chooser-screen";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { AutomaticPicture, OffPicture } from "@/components/art/art-picture";
import { useArtScene, useBoardArt, useTryOnBoard } from "@/hooks/use-board-art";
import { animationFor, DEFAULT_ART_SETTINGS, NO_ANIMATION, sameAnimation, SURPRISE } from "@/lib/board-art/after-checkin";
import { animationOn, animationsOn, CHECKIN_ANIMATIONS, drawCheckinAnimation, type AnimationLevel } from "@/lib/board-art/checkin-animation";
import { isSimpleBoard } from "@/lib/board";

const AUTOMATIC = "automatic";
const NONE = "none";
const REST_MS = 900;
const LEVELS: { id: AnimationLevel; moment: string; title: string }[] = [
  { id: "day", moment: "A regular day", title: "For every day" },
  { id: "goal", moment: "Weekly goal reached", title: "For the weekly goal" },
  { id: "extra", moment: "Past the goal", title: "For days past the goal" },
];

/** One celebration after another; where a moment falls. */
function inTurn(list: { id: number; moment: string }[], elapsed: number) {
  let at = elapsed % list.reduce((sum, { id }) => sum + CHECKIN_ANIMATIONS[id].ms + REST_MS, 0);
  for (const item of list) {
    const length = CHECKIN_ANIMATIONS[item.id].ms + REST_MS;
    if (at < length) return { ...item, at };
    at -= length;
  }
  return { ...list[0], at: 0 };
}

export function CelebrationChooser() {
  const device = useRoutedDevice();
  const { save, settings } = useBoardArt(device);
  const { demo, reachable, tryOut } = useTryOnBoard(device);
  const scene = useArtScene(device);
  const simple = isSimpleBoard(device);
  const today = device.logicalToday;
  const caps = device.artCaps ?? 0;

  const automatic = useMemo(
    () => LEVELS.filter((level) => !simple || level.id === "day").map(({ id, moment }) => ({ id: animationFor(DEFAULT_ART_SETTINGS, id, today, caps, scene.daysLit) ?? 0, moment })),
    [caps, scene.daysLit, simple, today],
  );
  const sections = useMemo<ChoiceSection[]>(() => {
    const draw = (id: number, at: number) => drawCheckinAnimation(id, scene.colors, scene.today, scene.after, scene.after, at, scene.daysLit);
    const choice = (id: number, moving: boolean): Choice => ({
      id: String(id),
      name: CHECKIN_ANIMATIONS[id].name,
      note: () => "This one at every check-in",
      preview: (elapsed) => draw(id, elapsed % (CHECKIN_ANIMATIONS[id].ms + REST_MS)),
      tile: <AnimationBoard device={device} id={id} moving={moving} />,
    });
    return [
      {
        choices: (moving) => [
          {
            id: AUTOMATIC,
            name: "Automatic",
            note: (elapsed) => {
              if (simple) return "Another one every day";
              const now = inTurn(automatic, elapsed);
              return `${now.moment}: ${CHECKIN_ANIMATIONS[now.id].name}`;
            },
            preview: (elapsed) => {
              const now = inTurn(automatic, elapsed);
              return draw(now.id, now.at);
            },
            tile: <AutomaticPicture device={device} />,
          },
          { id: NONE, name: "Off", none: true, note: () => "Today just lights up", preview: () => scene.after, tile: <OffPicture /> },
        ],
        id: AUTOMATIC,
        title: "Basics",
      },
      ...LEVELS.map((level) => ({ choices: (moving: boolean) => animationsOn(caps).filter((id) => CHECKIN_ANIMATIONS[id].level === level.id).map((id) => choice(id, moving)), id: level.id, title: level.title })),
    ];
  }, [automatic, caps, device, scene, simple]);

  const inUse = settings.day === NO_ANIMATION ? NONE : String(settings.day === SURPRISE ? AUTOMATIC : (animationOn(caps, settings.day - 1) ?? AUTOMATIC));
  return (
    <ChooserScreen
      deviceId={device.id}
      inUse={inUse}
      onTry={(id) => tryOut({ show: "off" }, id === AUTOMATIC ? automatic[0].id : Number(id))}
      onUse={(id) => save(sameAnimation(id === NONE ? NO_ANIMATION : id === AUTOMATIC ? SURPRISE : Number(id) + 1))}
      sections={sections}
      title="Celebration"
      tryState={demo ? "sample" : reachable ? "ready" : "offline"}
    />
  );
}
