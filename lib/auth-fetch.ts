// supabase-js erases the sign-in after a refused refresh, also when the refusal is only "too many
// tries" (429) or a web page instead of an answer (a firewall's 403). That signs people out for
// good. Only the sign-in service's own "no" may do that.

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

/**
 * When a sign-in can't be renewed, supabase-js says "no session" for up to a minute and sends requests
 * without it, although the person is still signed in. The server then refuses, or answers as if there
 * were no boards. Such a request counts as a lost connection instead: the app keeps what it shows and
 * asks again. The version check needs no sign-in and always goes out.
 */
export function neverWithoutSignIn(send: Fetch, { hasStoredSignIn, publicKey }: { hasStoredSignIn: () => Promise<boolean>; publicKey: string }): Fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/(rest|storage)\/v1\//.test(url) && !url.includes("/rest/v1/app_release_gates")) {
      const authorization = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get("authorization");
      // A sign-in that can't be read now is still there.
      if ((!authorization || authorization === `Bearer ${publicKey}`) && (await hasStoredSignIn().catch(() => true))) {
        throw new TypeError("Network request failed");
      }
    }
    return send(input, init);
  };
}
