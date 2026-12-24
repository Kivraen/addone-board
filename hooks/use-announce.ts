import { useEffect } from "react";

import { announce } from "@/lib/announce";

/** Reads a text aloud when it appears or changes, on a screen that stays where it is. */
export function useAnnounce(text: string | null | undefined) {
  useEffect(() => {
    if (text) announce(text);
  }, [text]);
}
