/**
 * Browsers only; see `use-web-unsaved-guard.web.ts`. On a phone the navigator's own
 * `usePreventRemove` sees every way out of a screen.
 */
export function useWebUnsavedGuard(_active: boolean, _onBrowserBack?: () => void) {}
