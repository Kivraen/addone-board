import { useEffect, useRef } from "react";

import { holdBrowserBack } from "@/lib/web-back-guard";

function entryIndex() {
  return (globalThis as { navigation?: { currentEntry?: { index?: number } } }).navigation?.currentEntry?.index;
}

/**
 * Keeps unsaved edits from being lost in a browser, where the navigator's
 * `usePreventRemove` does not see the browser's own buttons.
 *
 * While `active`: closing or reloading the tab asks first, and the browser's Back
 * button is undone and handed to `onBrowserBack`, which should leave through the
 * navigator so that the screen's usual question is asked.
 */
export function useWebUnsavedGuard(active: boolean, onBrowserBack?: () => void) {
  const latest = useRef(onBrowserBack);
  latest.current = onBrowserBack;
  const guardsBack = !!onBrowserBack;

  useEffect(() => {
    if (!active) return;

    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    if (!guardsBack) return () => window.removeEventListener("beforeunload", onBeforeUnload);

    const home = entryIndex();
    let restoring = false;
    const release = holdBrowserBack({
      handle: () => {
        if (restoring) {
          restoring = false;
          latest.current?.();
          return true;
        }
        const now = entryIndex();
        const delta = home !== undefined && now !== undefined ? home - now : 1;
        if (delta === 0) return false;
        restoring = true;
        window.history.go(delta);
        return true;
      },
    });

    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      release();
    };
  }, [active, guardsBack]);
}
