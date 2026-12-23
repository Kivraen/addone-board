type BackGuard = {
  /** Returns true when it has dealt with the step and the navigator must not see it. */
  handle: () => boolean;
};

let current: BackGuard | null = null;

// The navigator reacts to `popstate` synchronously and would unmount the screen being
// guarded. Listeners on `window` run in the order they were added, so this one has to be
// registered at startup, before the navigator mounts (see lib/web-runtime.web.ts).
window.addEventListener(
  "popstate",
  (event) => {
    if (current?.handle()) event.stopImmediatePropagation();
  },
  { capture: true },
);

/** Puts `guard` in charge of the browser's Back and Forward buttons until the returned function is called. */
export function holdBrowserBack(guard: BackGuard) {
  current = guard;
  return () => {
    if (current === guard) current = null;
  };
}
