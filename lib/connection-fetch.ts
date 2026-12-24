// Expo's fetch reports a lost connection in the phone's own words and language ("fetch failed: ...")
// and an aborted request without the name AbortError. The app and supabase-js look for the standard
// ones: "Network request failed" and AbortError. Browsers keep their own errors.

const BODY_READERS = ["arrayBuffer", "blob", "json", "text"] as const;

function named(error: unknown, signal: AbortSignal | null | undefined) {
  if (signal?.aborted) {
    return Object.assign(new Error("Aborted", { cause: error }), { name: "AbortError" });
  }
  return new TypeError("Network request failed", { cause: error });
}

/** `fetch`, looked up at each call, because error reporting may replace it later. */
export async function connectionFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (process.env.EXPO_OS === "web") {
    return fetch(input, init);
  }

  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    throw named(error, init?.signal);
  }

  // The answer has started, but the connection can still break before all of it is here.
  for (const reader of BODY_READERS) {
    const read = response[reader].bind(response) as () => Promise<unknown>;
    const guarded = async () => {
      try {
        return await read();
      } catch (error) {
        // Not JSON, or read twice: that is no connection problem.
        throw error instanceof SyntaxError || error instanceof TypeError ? error : named(error, init?.signal);
      }
    };
    Object.defineProperty(response, reader, { configurable: true, value: guarded });
  }
  return response;
}
