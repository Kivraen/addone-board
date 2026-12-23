// The start of the app when the server can't be asked. Pure: tested in tests/session-store.test.mjs.

interface RecoverPorts<T> {
  /** Called once, when the phone can't read its sign-in yet. */
  onUnreadable: () => void;
  pause: () => Promise<void>;
  /** Answers null for "nothing there". Throws for "can't be read now". */
  read: () => Promise<T | null>;
  /** False once something else decided, such as a new sign-in or the screen going away. */
  stillWaiting: () => boolean;
}

/**
 * Reads the stored sign-in, for as long as it takes. iOS can refuse the read while the phone
 * unlocks, and that must not leave a signed-in person on the sign-in page. Answers null when
 * something else decided first.
 */
export async function recoverStoredSession<T>({ onUnreadable, pause, read, stillWaiting }: RecoverPorts<T>): Promise<{ session: T | null } | null> {
  let hasTold = false;
  while (stillWaiting()) {
    try {
      const session = await read();
      return stillWaiting() ? { session } : null;
    } catch {
      if (!hasTold && stillWaiting()) {
        hasTold = true;
        onUnreadable();
      }
    }
    await pause();
  }
  return null;
}
