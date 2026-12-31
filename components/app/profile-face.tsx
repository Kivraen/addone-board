import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { type ComponentRef, useRef, useState } from "react";
import { View } from "react-native";
import Animated, { cancelAnimation, Easing, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";

import { Avatar } from "@/components/community/community-ui";
import { AtOnce } from "@/components/ui/at-once";
import { FloatingMenu } from "@/components/ui/floating-menu";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { plainProblem } from "@/lib/device-command-messages";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { announce } from "@/lib/announce";
import { canTakePhoto, prepareProfilePhoto } from "@/lib/profile-photo";
import { failures } from "@/lib/observability";
import { MOTION } from "@/lib/motion";
import { hush, sayProblem } from "@/lib/said";
import type { SocialProfilePhotoAsset } from "@/types/addone";

/** So many lights in a row. */
const LIGHTS = 9;
const COVER_MS = 420;
const REVEAL_MS = 900;
const BREATH_MS = 1_500;
/** How much later the edge begins than the middle, as a part of the whole. */
const SPREAD = 0.62;
/** A picture that is still not on the screen by then is waited for no longer. */
const SHOWN_MS = 1_500;
/** A saved photo that can't be read back by then shows from the phone. */
const READ_BACK_MS = 6_000;
const GAP = theme.colors.bgBase;
const OFF = "#17191C";

/** `far`: from the middle, 0 to 1. `turn`: when it breathes. */
const PLACES = Array.from({ length: LIGHTS * LIGHTS }, (_, index) => {
  const row = Math.floor(index / LIGHTS);
  const col = index % LIGHTS;
  const middle = (LIGHTS - 1) / 2;
  return { col, far: Math.min(1, Math.hypot(row - middle, col - middle) / (middle * 1.25)), row, turn: ((row * 7 + col * 13) % 11) / 11 };
});

const part = (at: number, far: number) => {
  "worklet";
  return Math.min(1, Math.max(0, (at - far * SPREAD) / (1 - SPREAD)));
};

function Tile({ col, cover, far, open, reveal, row, side, turn, wave }: (typeof PLACES)[number] & { cover: SharedValue<number>; open: SharedValue<number>; reveal: SharedValue<number>; side: number; wave: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const on = part(cover.value, far);
    const off = part(reveal.value, far);
    const breath = 0.5 + 0.34 * Math.sin((wave.value - turn) * Math.PI * 2);
    return { opacity: on * (1 - open.value * (1 - breath)) * (1 - off) };
  });
  return <Animated.View style={[{ position: "absolute", left: col * side, top: row * side, width: side + 0.5, height: side + 0.5, backgroundColor: OFF }, style]} />;
}

function Gaps({ cover, reveal, side, size }: { cover: SharedValue<number>; reveal: SharedValue<number>; side: number; size: number }) {
  const style = useAnimatedStyle(() => ({ opacity: Math.min(1, cover.value * 1.6) * (1 - Math.max(0, (reveal.value - 0.35) / 0.65)) }));
  return (
    <Animated.View style={[{ position: "absolute", inset: 0 }, style]}>
      {Array.from({ length: LIGHTS + 1 }, (_, line) => (
        <View key={line}>
          <View style={{ position: "absolute", left: line * side - 1.5, top: 0, width: 3, height: size, backgroundColor: GAP }} />
          <View style={{ position: "absolute", top: line * side - 1.5, left: 0, height: 3, width: size, backgroundColor: GAP }} />
        </View>
      ))}
    </Animated.View>
  );
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** My face on Profile. A tap changes the photo, which is saved at once; while it is on its way it stands there in lights. */
export function ProfileFace({ isReady, name, onUnfinished, size, url }: { /** The profile is read, so it can be changed. */ isReady: boolean; name: string | null; /** Without a name yet: what a tap does instead. */ onUnfinished: (() => void) | null; size: number; url: string | null }) {
  const reduced = useReducedMotion();
  const { savePhoto } = useSocialProfile();
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [asks, setAsks] = useState(false);
  const [isChanging, setIsChanging] = useState(false);
  // The new one lies under the lights once they cover the old one.
  const [shown, setShown] = useState<{ url: string | null } | null>(null);
  const cover = useSharedValue(0);
  /** 0: the lights cover everything. 1: what lies under them shines through, each light breathing in its own turn. */
  const open = useSharedValue(0);
  const reveal = useSharedValue(0);
  const wave = useSharedValue(0);

  const isShown = useRef<(() => void) | null>(null);
  /** Lays another picture under the closed lights, and is done once it is really there. */
  async function lay(under: { url: string | null } | null) {
    const target = under ? under.url : url;
    const displayed = new Promise<void>((resolve) => (isShown.current = resolve));
    setShown(under);
    await Promise.race(target ? [displayed, wait(SHOWN_MS)] : [wait(60)]);
    isShown.current = null;
  }

  async function change(photo: SocialProfilePhotoAsset | null) {
    hush("photo");
    setIsChanging(true);
    reveal.value = 0;
    wave.value = 0;
    cover.value = 0;
    open.value = 0;
    cover.value = withTiming(1, { duration: reduced ? 0 : COVER_MS, easing: Easing.linear });
    if (!reduced) wave.value = withDelay(COVER_MS, withRepeat(withTiming(1, { duration: BREATH_MS, easing: Easing.linear }), -1));
    const covered = wait(reduced ? 0 : COVER_MS + 40).then(async () => {
      await lay({ url: photo?.uri ?? null });
      open.value = withTiming(1, { duration: reduced ? 0 : MOTION.move });
    });
    try {
      const [saved] = await Promise.all([savePhoto(photo), covered]);
      // Read back before it takes the place of the one from the phone: otherwise the face would go empty for a moment.
      if (saved) await Promise.race([Image.prefetch(saved).catch(() => false), wait(READ_BACK_MS)]);
      // Held until the lights are gone: `url` may still be the old one for a moment.
      setShown({ url: saved });
      triggerPrimaryActionSuccessHaptic();
      announce(photo ? "Photo saved" : "Photo removed");
    } catch (error) {
      await covered;
      // The lights close again before the old one is back: two pictures never change in sight.
      open.value = withTiming(0, { duration: reduced ? 0 : MOTION.move });
      await wait(reduced ? 0 : MOTION.move + 40);
      await lay(null);
      failures.note(error, "profile-photo");
      triggerPrimaryActionFailureHaptic();
      sayProblem("photo", plainProblem(error, "Your photo wasn’t saved. Try again."));
    }
    reveal.value = withTiming(1, { duration: reduced ? 0 : REVEAL_MS, easing: Easing.linear });
    await wait(reduced ? 0 : REVEAL_MS + 40);
    cancelAnimation(wave);
    setShown(null);
    setIsChanging(false);
  }

  async function pick(from: "camera" | "library") {
    let photo: SocialProfilePhotoAsset;
    try {
      const allowed = from === "camera" ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!allowed.granted) {
        triggerPrimaryActionFailureHaptic();
        sayProblem("photo", from === "camera" ? "Allow camera access to take a photo." : "Allow photo access to choose a photo.");
        return;
      }
      const options: ImagePicker.ImagePickerOptions = { allowsEditing: true, aspect: [1, 1], mediaTypes: ["images"], quality: 0.85 };
      const result = from === "camera" ? await ImagePicker.launchCameraAsync({ ...options, cameraType: ImagePicker.CameraType.front }) : await ImagePicker.launchImageLibraryAsync(options);
      const picked = result.canceled ? null : result.assets[0];
      if (!picked) return;
      photo = await prepareProfilePhoto({ mimeType: picked.mimeType, uri: picked.uri });
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      sayProblem("photo", plainProblem(error, from === "camera" ? "The camera didn’t open. Choose a photo instead." : "We couldn’t open that picture. Try another one."));
      return;
    }
    await change(photo);
  }

  const now = shown ? shown.url : url;
  const side = size / LIGHTS;
  return (
    <>
      <Press
        accessibilityLabel={url ? "Change your photo" : "Add a photo"}
        accessibilityRole="button"
        accessibilityState={{ busy: isChanging }}
        disabled={!isReady || isChanging}
        feedback="push"
        onPress={() => {
          triggerNavigationHaptic();
          if (onUnfinished) onUnfinished();
          else setAsks(true);
        }}
      >
        <View ref={anchor} style={{ width: size, height: size }}>
          <AtOnce.Provider value={isChanging}>
            <Avatar name={name} onShown={() => isShown.current?.()} size={size} url={now} />
          </AtOnce.Provider>
          {isChanging ? (
            <View pointerEvents="none" style={{ position: "absolute", width: size, height: size, borderRadius: size / 2, overflow: "hidden" }}>
              {PLACES.map((place) => <Tile {...place} cover={cover} key={`${place.row} ${place.col}`} open={open} reveal={reveal} side={side} wave={wave} />)}
              <Gaps cover={cover} reveal={reveal} side={side} size={size} />
            </View>
          ) : null}
          {isReady ? (
            <View style={{ position: "absolute", right: 0, bottom: 0, width: 34, height: 34, borderRadius: 17, borderWidth: 3, borderColor: theme.colors.bgBase, backgroundColor: "#2A2C30", alignItems: "center", justifyContent: "center" }}>
              <Icon color={theme.colors.textPrimary} name="camera" size={14} weight="semibold" />
            </View>
          ) : null}
        </View>
      </Press>
      {asks ? (
        <FloatingMenu
          anchor={anchor}
          choices={[
            { icon: "photos", id: "library", label: "Choose a photo" },
            ...(canTakePhoto() ? [{ icon: "camera" as const, id: "camera", label: "Take a photo" }] : []),
            ...(url ? [{ icon: "trash" as const, id: "remove", label: "Remove photo" }] : []),
          ]}
          onChoose={(id) => {
            setAsks(false);
            if (id === "remove") void change(null);
            else void pick(id as "camera" | "library");
          }}
          onClose={() => setAsks(false)}
          wide={220}
        />
      ) : null}
    </>
  );
}
