/** Browsers only; phones use the navigator's `usePreventRemove`. See web-back-guard.web.ts. */
export function holdBrowserBack(_guard: { handle: () => boolean }) {
  return () => {};
}
