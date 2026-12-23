// supabase-js erases the sign-in after every refused refresh except 502, 503 and 504. So a busy
// or broken server (500, 429, Cloudflare's 520 to 530, a web page instead of an answer) signs
// people out for good. Only the sign-in service's own "no" may do that.

type Fetch = typeof fetch;

const isServerFault = (status: number) => status >= 500 || status === 429 || status === 408;

/** The sign-in service says no in JSON, with a code, and never with 408, 429 or 5xx. */
export function isSignInRefusal(status: number, body: unknown) {
  if (isServerFault(status)) {
    return false;
  }

  const answer = body as { code?: unknown; error?: unknown; error_code?: unknown } | null;
  return Boolean(answer?.error_code ?? answer?.code ?? answer?.error);
}

async function isRefusal(response: Response) {
  // Before the body: a broken server may never finish sending one.
  if (isServerFault(response.status)) {
    return false;
  }

  try {
    return isSignInRefusal(response.status, await response.clone().json());
  } catch {
    return false;
  }
}

export function keepSignInOnServerFaults(send: Fetch): Fetch {
  return async (input, init) => {
    const response = await send(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (response.ok || !url.includes("/auth/v1/token?grant_type=refresh_token") || (await isRefusal(response))) {
      return response;
    }

    // 503 is what supabase-js tries again.
    return new Response(JSON.stringify({ msg: `Sign-in service unavailable (${response.status})` }), {
      headers: { "content-type": "application/json" },
      status: 503,
    });
  };
}
