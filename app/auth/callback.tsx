import * as Linking from "expo-linking";
import { type Href, Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";

import { BootScreen } from "@/components/app/boot-screen";
import { MessageScreen } from "@/components/app/message-screen";
import { Button } from "@/components/ui/button";
import { plainAuthError } from "@/lib/device-command-messages";
import { getReturnPath } from "@/lib/return-path";
import { useAuth } from "@/hooks/use-auth";

function firstValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0];
  }

  return value;
}

export default function AuthCallbackScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const incomingUrl = Linking.useURL();
  const { consumeAuthCallback, mode, status } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [handled, setHandled] = useState(false);

  const fallbackUrl = useMemo(() => {
    const accessToken = firstValue(params.access_token);
    const code = firstValue(params.code);
    const refreshToken = firstValue(params.refresh_token);
    const tokenHash = firstValue(params.token_hash);
    const type = firstValue(params.type);
    const errorDescription = firstValue(params.error_description);
    const nextError = firstValue(params.error);

    if (!accessToken && !code && !refreshToken && !tokenHash && !type && !errorDescription && !nextError) {
      return null;
    }

    return Linking.createURL("/auth/callback", {
      queryParams: {
        access_token: accessToken,
        code,
        error: nextError,
        error_description: errorDescription,
        refresh_token: refreshToken,
        token_hash: tokenHash,
        type,
      },
    });
  }, [
    params.access_token,
    params.code,
    params.error,
    params.error_description,
    params.refresh_token,
    params.token_hash,
    params.type,
  ]);

  useEffect(() => {
    if (mode === "demo") {
      return;
    }

    if (status === "signedIn") {
      router.replace(getReturnPath() as Href);
      return;
    }

    if (handled) {
      return;
    }

    const nextUrl =
      incomingUrl ??
      fallbackUrl ??
      (Platform.OS === "web" && typeof window !== "undefined" ? window.location.href : null);

    if (!nextUrl) {
      setError("This link has no sign-in in it. Go back and ask for a new code.");
      setHandled(true);
      return;
    }

    setHandled(true);

    consumeAuthCallback(nextUrl).then((nextError) => {
      if (nextError) {
        setError(plainAuthError(nextError, "The link didn’t work or was used already. Go back and ask for a new code."));
        return;
      }

      router.replace(getReturnPath() as Href);
    });
  }, [consumeAuthCallback, fallbackUrl, handled, incomingUrl, mode, router, status]);

  if (mode === "demo") {
    return <Redirect href="/" />;
  }

  if (!error) return <BootScreen />;

  return (
    <MessageScreen body={error} title="Couldn’t sign in">
      <Button label="Back to sign in" onPress={() => router.replace("/sign-in")} />
    </MessageScreen>
  );
}
