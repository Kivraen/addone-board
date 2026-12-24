/** Runs `task` once the app has drawn what is pending. Answers how to call it off. */
export function whenIdle(task: () => void) {
  // Safari has no requestIdleCallback.
  if (typeof requestIdleCallback !== "function") {
    const timer = setTimeout(task, 0);
    return () => clearTimeout(timer);
  }

  const handle = requestIdleCallback(task, { timeout: 500 });
  return () => cancelIdleCallback(handle);
}
