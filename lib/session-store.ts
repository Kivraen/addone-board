// Keeps the sign-in on the phone. Pure logic, so the tests can break each store on purpose.
//
// A refresh token works once. If a save fails and an older copy is read at the next start,
// the server refuses it and the person is signed out. So: every save is read back, every
// read takes the newest copy, and a copy that can't be erased is never used again.

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  remove(key: string): Promise<void>;
  set(key: string, value: string): Promise<void>;
}

export interface SessionStorePorts {
  /** Ordinary app storage. Holds a copy only while the secure store refuses one. */
  fallback: KeyValueStore;
  /** Never gets the value, only which step failed. */
  onFault?: (step: "read" | "remove" | "save", error: unknown) => void;
  /** Where versions up to 2.0.0 saved. Read once more, then emptied. */
  previous: KeyValueStore;
  secure: KeyValueStore;
  wait?: (ms: number) => Promise<void>;
}

const READ_ATTEMPTS = 5;
const READ_RETRY_MS = 400;

function expiresAt(value: string): number {
  try {
    const parsed = JSON.parse(value) as { expires_at?: unknown } | null;
    return typeof parsed?.expires_at === "number" ? parsed.expires_at : 0;
  } catch {
    return 0;
  }
}

export function createSessionStore({ fallback, onFault, previous, secure, wait }: SessionStorePorts): KeyValueStore {
  const pause = wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // Two small notes in ordinary storage, times only: which sign-ins ended, and how new the last save was.
  const endedKey = (key: string) => `${key}.ended`;
  const savedKey = (key: string) => `${key}.saved`;
  // The copy this run last read or saved: right even when every store fails, and quicker.
  const known = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();

  // One at a time: a read between the two halves of a save could see the older copy.
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work, work);
    queue = result.catch(() => undefined);
    return result;
  }

  async function readPatiently(store: KeyValueStore, key: string) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await store.get(key);
      } catch (error) {
        if (attempt === READ_ATTEMPTS) {
          throw error;
        }
        await pause(READ_RETRY_MS);
      }
    }
  }

  /** True when the store surely holds nothing under this key any more. */
  async function erase(store: KeyValueStore, key: string) {
    try {
      await store.remove(key);
      return (await store.get(key)) === null;
    } catch (error) {
      onFault?.("remove", error);
      return false;
    }
  }

  /** 0 when there is no such note. Throws when it can't be read: guessing 0 could bring back an ended sign-in. */
  async function readNote(noteKey: string) {
    return Number((await readPatiently(fallback, noteKey)) ?? 0) || 0;
  }

  async function read(key: string): Promise<string | null> {
    const remembered = known.get(key);
    if (remembered !== undefined) {
      return remembered;
    }

    // Everything saved up to this moment belongs to a sign-in that ended.
    const ended = await readNote(endedKey(key));
    // Only this version writes the note. A copy in ordinary storage without it was left behind by an
    // earlier version, at a sign-out or a failed save, and is never trusted.
    const saved = await readNote(savedKey(key));
    let newest: string | null = null;
    let fault: { error: unknown } | null = null;

    for (const store of [secure, previous, fallback]) {
      try {
        const value = await readPatiently(store, key);
        const isLeftover = store === fallback && saved === 0;
        if (value === null || isLeftover || (ended > 0 && expiresAt(value) <= ended)) {
          continue;
        }
        if (newest === null || expiresAt(value) > expiresAt(newest)) {
          newest = value;
        }
      } catch (error) {
        onFault?.("read", error);
        fault = { error };
      }
    }

    // "Can't read it now" is not "signed out". Answering null, or an older copy that the server
    // will refuse, would end a good sign-in.
    if (fault) {
      const isSignedOut = ended > 0 && saved === 0;
      if (newest === null ? !isSignedOut : expiresAt(newest) < saved) {
        throw fault.error;
      }
    }
    if (newest !== null) {
      known.set(key, newest);
    }
    return newest;
  }

  async function save(key: string, value: string) {
    known.set(key, value);
    let isSecure = false;
    try {
      await secure.set(key, value);
      isSecure = (await secure.get(key)) === value;
      if (!isSecure) {
        onFault?.("save", new Error("The secure store returned another value than the one saved."));
      }
    } catch (error) {
      onFault?.("save", error);
    }

    // The new copy is safe before an old one goes.
    let isKept = isSecure;
    if (isSecure) {
      await erase(fallback, key);
    } else {
      try {
        // Without a note, whatever is there was left by an earlier version. It must be gone before
        // the note is written, or it would be trusted when the copy below can't be saved.
        const hasNote = (await readNote(savedKey(key)).catch(() => 0)) > 0;
        if (!hasNote && !(await erase(fallback, key))) {
          throw new Error("An older copy in ordinary storage can't be removed.");
        }
        // The note first: without it the copy would not be trusted.
        await fallback.set(savedKey(key), String(expiresAt(value)));
        await fallback.set(key, value);
        isKept = true;
      } catch (error) {
        // Signed in for this run only. Refusing the sign-in altogether would be worse.
        onFault?.("save", error);
      }
    }
    if (isKept) {
      await erase(previous, key);
      await fallback.set(savedKey(key), String(expiresAt(value))).catch(() => undefined);
    }
  }

  async function remove(key: string) {
    const remembered = known.get(key);
    known.delete(key);
    // The mark goes first and stays if a copy can't be erased.
    // The last save counts too, for a copy that can be neither read nor erased now.
    // So does the copy in memory, which may come from an entry that has no note.
    let ended = Math.max(
      remembered === undefined ? 0 : expiresAt(remembered),
      await readNote(endedKey(key)).catch(() => 0),
      await readNote(savedKey(key)).catch(() => 0),
    );
    for (const store of [secure, previous, fallback]) {
      const value = await store.get(key).catch(() => null);
      if (value !== null) {
        ended = Math.max(ended, expiresAt(value));
      }
    }
    if (ended > 0) {
      await fallback.set(endedKey(key), String(ended)).catch((error) => onFault?.("remove", error));
    }
    await fallback.remove(savedKey(key)).catch(() => undefined);

    const erased = [await erase(secure, key), await erase(previous, key), await erase(fallback, key)];
    if (ended > 0 && erased.every(Boolean)) {
      await fallback.remove(endedKey(key)).catch(() => undefined);
    }
  }

  return {
    get: (key) => inTurn(() => read(key)),
    remove: (key) => inTurn(() => remove(key)),
    set: (key, value) => inTurn(() => save(key, value)),
  };
}
