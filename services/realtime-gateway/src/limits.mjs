// Small, dependency-free limiters used by the gateway. Nothing here has side
// effects at import time; every clock and timer is passed in so tests can
// drive them deterministically.

/**
 * Per-key token bucket with a bounded number of tracked keys.
 *
 * - `capacity` tokens are available in a burst; tokens refill continuously at
 *   `refillPerSecond`.
 * - A key that has refilled to capacity is indistinguishable from a key that was
 *   never seen, so it can be forgotten without changing behaviour. That is how
 *   memory stays bounded: when `maxKeys` is reached, full buckets are swept
 *   first, then the least recently used key is evicted.
 */
export function createTokenBucketLimiter({ capacity, refillPerSecond, maxKeys = 10_000, now }) {
  if (!(capacity > 0) || !(refillPerSecond > 0)) {
    throw new Error("Token bucket needs a positive capacity and refill rate.");
  }

  const buckets = new Map();
  const refillPerMs = refillPerSecond / 1000;

  function refill(bucket, at) {
    const elapsed = Math.max(0, at - bucket.updatedAt);
    bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillPerMs);
    bucket.updatedAt = at;
  }

  function makeRoom(at) {
    if (buckets.size < maxKeys) return;
    for (const [key, bucket] of buckets) {
      refill(bucket, at);
      if (bucket.tokens >= capacity) buckets.delete(key);
    }
    while (buckets.size >= maxKeys) {
      // Map iteration order is insertion order and every access re-inserts,
      // so the first key is the least recently used one.
      const oldest = buckets.keys().next().value;
      buckets.delete(oldest);
    }
  }

  return {
    tryRemove(key, cost = 1) {
      const at = now();
      let bucket = buckets.get(key);
      if (bucket) {
        buckets.delete(key);
        refill(bucket, at);
      } else {
        makeRoom(at);
        bucket = { tokens: capacity, updatedAt: at };
      }
      buckets.set(key, bucket);

      if (bucket.tokens >= cost) {
        bucket.tokens -= cost;
        return true;
      }
      return false;
    },
    size() {
      return buckets.size;
    },
  };
}

/**
 * Bounded work runner.
 *
 * - At most `maxInFlight` tasks run at once and at most `maxQueued` wait.
 * - One key (a device) may have at most `maxRunningPerKey` tasks running and
 *   `maxPendingPerKey` running + waiting, so a single device can neither fill
 *   the shared queue nor take every running slot.
 * - Waiting work is started round-robin across keys, oldest first within a key.
 * - Each task gets an AbortSignal. After `taskTimeoutMs` the signal is aborted
 *   and the caller gets `outcome: "timeout"`. If the task ignores the abort it
 *   becomes an orphan: it gives its slot back only while fewer than
 *   `maxOrphaned` orphans exist; past that it keeps its slot until it really
 *   settles. So at most maxInFlight + maxOrphaned tasks are ever outstanding.
 *
 * `run(key, task)` resolves to `{ accepted: false, reason }` when the task was
 * refused, or `{ accepted: true, outcome: "ok" | "error" | "timeout", value, error }`
 * once it settled or timed out. It never rejects.
 */
export function createWorkLimiter({
  maxInFlight,
  maxQueued,
  maxPendingPerKey,
  maxRunningPerKey = maxPendingPerKey,
  taskTimeoutMs,
  maxOrphaned = maxInFlight,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let inFlight = 0;
  let orphaned = 0;
  let queued = 0;
  const keys = new Map(); // key -> { running, waiting: [], pending, ready }
  let ready = [];
  let readyHead = 0;

  function markReady(state, key) {
    if (!state.ready && state.waiting.length > 0 && state.running < maxRunningPerKey) {
      state.ready = true;
      ready.push(key);
    }
  }

  function forget(key, state) {
    if (state.pending === 0 && state.running === 0 && state.waiting.length === 0) keys.delete(key);
  }

  function start(key, state, entry) {
    inFlight += 1;
    state.running += 1;
    let answered = false;
    let slotHeld = true;
    let isOrphan = false;
    let timer = null;
    const controller = new AbortController();

    const freeSlot = () => {
      if (!slotHeld) return;
      slotHeld = false;
      inFlight -= 1;
      state.running -= 1;
      markReady(state, key);
      forget(key, state);
      pump();
    };

    const answer = (result) => {
      if (answered) return;
      answered = true;
      if (timer) clearTimer(timer);
      state.pending -= 1;
      forget(key, state);
      entry.resolve({ accepted: true, ...result });
    };

    const settle = (result) => {
      if (isOrphan) {
        isOrphan = false;
        orphaned -= 1;
      }
      answer(result);
      freeSlot();
    };

    if (taskTimeoutMs > 0) {
      timer = setTimer(() => {
        timer = null;
        controller.abort(new Error("gateway handler timeout"));
        answer({ outcome: "timeout" });
        if (orphaned < maxOrphaned) {
          isOrphan = true;
          orphaned += 1;
          freeSlot();
        }
      }, taskTimeoutMs);
    }

    let promise;
    try {
      promise = Promise.resolve(entry.task(controller.signal));
    } catch (error) {
      promise = Promise.reject(error);
    }
    promise.then(
      (value) => settle({ outcome: "ok", value }),
      (error) => settle({ outcome: controller.signal.aborted ? "timeout" : "error", error }),
    );
  }

  function pump() {
    while (inFlight < maxInFlight && readyHead < ready.length) {
      const key = ready[readyHead];
      readyHead += 1;
      if (readyHead > 1024 && readyHead * 2 > ready.length) {
        ready = ready.slice(readyHead);
        readyHead = 0;
      }
      const state = keys.get(key);
      if (!state) continue;
      state.ready = false;
      if (state.waiting.length === 0 || state.running >= maxRunningPerKey) continue;
      const entry = state.waiting.shift();
      queued -= 1;
      start(key, state, entry);
      markReady(state, key); // back of the line: round-robin across keys
    }
  }

  return {
    run(key, task) {
      const state = keys.get(key) ?? { pending: 0, ready: false, running: 0, waiting: [] };
      if (state.pending >= maxPendingPerKey) {
        return Promise.resolve({ accepted: false, reason: "device_backlog" });
      }
      const canStartNow = inFlight < maxInFlight && state.running < maxRunningPerKey;
      if (!canStartNow && queued >= maxQueued) {
        return Promise.resolve({ accepted: false, reason: "queue_full" });
      }

      keys.set(key, state);
      state.pending += 1;
      return new Promise((resolve) => {
        state.waiting.push({ resolve, task });
        queued += 1;
        markReady(state, key);
        pump();
      });
    },
    stats() {
      return { inFlight, orphaned, queued, trackedKeys: keys.size };
    },
  };
}

/**
 * Logs a given (key, reason) pair at most once per window, and reports how many
 * were suppressed in between. Stops a flooding device from flooding the log.
 */
export function createThrottledLogger({ log, now, windowMs = 60_000, maxKeys = 10_000 }) {
  const seen = new Map();

  return function logThrottled(key, message) {
    const at = now();
    const entry = seen.get(key);
    if (entry && at - entry.loggedAt < windowMs) {
      entry.suppressed += 1;
      return;
    }

    if (!entry && seen.size >= maxKeys) seen.clear();
    const suppressed = entry?.suppressed ?? 0;
    seen.set(key, { loggedAt: at, suppressed: 0 });
    log(suppressed > 0 ? `${message} (${suppressed} similar suppressed)` : message);
  };
}
