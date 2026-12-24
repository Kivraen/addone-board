// A read that never answers would leave a page on its placeholder. After a while it counts as failed.

/** Longer than a slow phone connection needs, as for the calls to a board. */
export const READ_LIMIT_MS = 15_000;

const LATE_MS = 2_000;

export class NoAnswerError extends Error {
  constructor() {
    super("No answer in time.");
    this.name = "NoAnswerError";
  }
}

/** Only for reads: a change that got no answer may still have been saved. */
export async function withReadLimit<T>(read: PromiseLike<T>, limitMs = READ_LIMIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        const wait = () => {
          const began = Date.now();
          timer = setTimeout(() => {
            // Far too late: the phone had put the app to sleep, and the read with it. Its time starts again.
            if (Date.now() - began > limitMs + LATE_MS) wait();
            else reject(new NoAnswerError());
          }, limitMs);
        };
        wait();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
