// A followed board as a picture to send: the board, whose it is and its numbers.

import { Image } from "expo-image";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Share, Text, View, type ViewInstance } from "react-native";
import { captureRef, releaseCapture } from "react-native-view-shot";

import { BoardPhoto } from "@/components/board/board-photo";
import { theme } from "@/constants/theme";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { boardStatsForMode } from "@/lib/board-stats";
import { withAlpha } from "@/lib/color";
import { sayProblem } from "@/lib/said";
import { triggerPrimaryActionFailureHaptic } from "@/lib/haptics";
import { shareViewAsImage } from "@/lib/share-image";
import type { SharedBoard } from "@/types/addone";

import { BoardMetrics } from "./community-board-card";
import { initials } from "./community-ui";

const PICTURE_WIDTH = 440;
/** A photo that doesn't load in this time is left out of the picture. */
const PHOTO_WAIT_MS = 1_500;
const DRAW_WAIT_MS = 180;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function toFileUri(uri: string) {
  return uri.startsWith("file://") ? uri : `file://${uri}`;
}

/** The system deletes a capture when it likes, so the share sheet gets its own copy. */
async function copyForSharing(uri: string) {
  const copy = new File(Paths.cache, `shared-board-${Date.now()}.png`);
  await new File(toFileUri(uri)).copy(copy);
  releaseCapture(uri);
  return copy.uri;
}

function BoardPicture({ board, onReady }: { board: SharedBoard; onReady: () => void }) {
  const cells = useMemo(() => buildBoardCells(board), [board]);
  const palette = useMemo(() => getMergedPalette(board.paletteId, board.customPalette), [board]);
  const stats = useMemo(() => boardStatsForMode(board), [board]);
  const hasPhoto = Boolean(board.ownerAvatarUrl);
  useEffect(() => {
    if (!hasPhoto) onReady();
  }, [hasPhoto, onReady]);
  const avatar = { width: 52, height: 52, borderRadius: 26, backgroundColor: withAlpha(theme.colors.textPrimary, 0.1) } as const;
  return (
    <View style={{ width: PICTURE_WIDTH, gap: 22, backgroundColor: theme.colors.bgBase, paddingHorizontal: 24, paddingTop: 28, paddingBottom: 28 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        {board.ownerAvatarUrl ? (
          <Image onError={onReady} onLoad={onReady} source={{ uri: board.ownerAvatarUrl }} style={avatar} />
        ) : (
          <View style={{ ...avatar, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: theme.colors.textPrimary, fontSize: 19, fontWeight: "600" }}>{initials(board.ownerName)}</Text>
          </View>
        )}
        <View style={{ flex: 1, gap: 2 }}>
          <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 24, lineHeight: 30, fontWeight: "600", letterSpacing: -0.6 }}>
            {board.ownerName}
          </Text>
          <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 17, lineHeight: 22 }}>
            {board.habitName}
          </Text>
        </View>
      </View>
      <BoardPhoto cells={cells} palette={palette} />
      <BoardMetrics stats={stats} />
    </View>
  );
}

/** `element` has to be on the page: the picture is drawn there, off screen, only while sharing. */
export function useShareBoard(board: SharedBoard): { busy: boolean; element: ReactNode; share: () => void } {
  const isMounted = useIsMountedRef();
  const picture = useRef<ViewInstance>(null);
  // Kept from the tap: a swipe meanwhile brings another board to the front, and that one isn't to be sent.
  const [sharing, setSharing] = useState<SharedBoard | null>(null);
  const readyRef = useRef<() => void>(() => undefined);
  const [onReady] = useState(() => () => readyRef.current());

  async function share() {
    if (sharing) return;
    const ready = new Promise<void>((resolve) => {
      readyRef.current = resolve;
    });
    setSharing(board);
    try {
      await Promise.race([ready, pause(PHOTO_WAIT_MS)]);
      await pause(DRAW_WAIT_MS);
      if (!picture.current) return;
      const title = `${board.ownerName}’s progress`;
      if (process.env.EXPO_OS === "web") {
        await shareViewAsImage(picture.current, { fileName: "addone-board.png", title });
        return;
      }
      const captured = await captureRef(picture, {
        format: "png",
        quality: 1,
        result: "tmpfile",
        // Draws the layers without them being on screen.
        useRenderInContext: process.env.EXPO_OS === "ios",
      });
      const uri = await copyForSharing(captured);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { dialogTitle: title, mimeType: "image/png", UTI: "public.png" });
      } else {
        await Share.share({ message: `${board.ownerName} · ${board.habitName}`, url: uri });
      }
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      sayProblem(`share ${board.id}`, "The picture couldn’t be made");
      console.warn("Failed to share a board", error);
    } finally {
      if (isMounted.current) setSharing(null);
    }
  }

  return {
    busy: sharing !== null,
    element: sharing ? (
      <View pointerEvents="none" style={{ position: "absolute", top: 0, left: -10_000 }}>
        <View collapsable={false} ref={picture}>
          <BoardPicture board={sharing} onReady={onReady} />
        </View>
      </View>
    ) : null,
    share: () => void share(),
  };
}
