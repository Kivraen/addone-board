// How long the app waits at the start to hear whether this version is too old. Pure: tested in
// tests/release-gate.test.mjs.

interface GatePorts<T> {
  ask: () => PromiseLike<T>;
  onAnswer: (answer: T) => void;
  /** Open the app without an answer. Can be followed by a late onAnswer. */
  onUnavailable: () => void;
  patienceMs: number;
  /** Whether this very version was allowed the last time. Then the app opens, and the answer still counts. */
  wasAllowed?: () => Promise<boolean>;
}

/**
 * The question goes through the signed-in client, which first renews an expired sign-in and
 * tries that for half a minute or more when the server is down. Returns a function that stops it.
 */
export function followReleaseGate<T>({ ask, onAnswer, onUnavailable, patienceMs, wasAllowed }: GatePorts<T>): () => void {
  let isStopped = false;
  let isOpen = false;
  const open = () => {
    if (!isStopped && !isOpen) {
      isOpen = true;
      onUnavailable();
    }
  };
  const timer = setTimeout(open, patienceMs);
  let isAnswered = false;
  void wasAllowed?.().then(
    (allowed) => {
      if (allowed && !isAnswered) open();
    },
    () => undefined,
  );

  void (async () => {
    try {
      const answer = await ask();
      isAnswered = true;
      if (!isStopped) {
        onAnswer(answer);
      }
    } catch {
      open();
    } finally {
      clearTimeout(timer);
    }
  })();

  return () => {
    isStopped = true;
    clearTimeout(timer);
  };
}
