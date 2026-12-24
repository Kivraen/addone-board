import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Tells the server that a Wi-Fi recovery is over, once per try. The board's data is read every second
 * or so meanwhile, so nothing here may depend on it: a new reading must not drop the answer.
 * After a failure it waits for `retry`, which belongs on a button: called by itself it would ask without end.
 */
export function useFinishRecovery({ finish, needed, onFinished, sessionId }: {
  finish: (sessionId: string) => Promise<unknown>;
  /** The board is back and the session is still open. */
  needed: boolean;
  onFinished: () => void;
  sessionId: string | null;
}) {
  const [isFinishing, setIsFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The session being finished; null when none is, after a failure, and once the page is gone.
  const currentRef = useRef<string | null>(null);
  const latestRef = useRef({ finish, onFinished, sessionId });
  useEffect(() => {
    latestRef.current = { finish, onFinished, sessionId };
  });

  useEffect(() => {
    if (!needed || !sessionId || error || currentRef.current === sessionId) return;
    currentRef.current = sessionId;
    setIsFinishing(true);
    latestRef.current
      .finish(sessionId)
      .then(() => {
        // Restarted meanwhile: the old answer says nothing about the new session.
        const { onFinished: done, sessionId: now } = latestRef.current;
        if (currentRef.current === sessionId && (now === null || now === sessionId)) done();
      })
      .catch((failure) => {
        if (currentRef.current !== sessionId) return;
        currentRef.current = null;
        setError(failure instanceof Error ? failure.message : "We couldn't finish recovery.");
      })
      .finally(() => {
        // Null: it failed just now, or the page is gone.
        if (currentRef.current === sessionId || currentRef.current === null) setIsFinishing(false);
      });
  }, [error, needed, sessionId]);

  useEffect(
    () => () => {
      currentRef.current = null;
    },
    [],
  );

  /** Forgets the failure. Tries again if it is still needed. */
  const retry = useCallback(() => setError(null), []);
  return { error, isFinishing, retry };
}
