import { Stack, useRouter } from "expo-router";

import { MessageScreen } from "@/components/app/message-screen";
import { Button } from "@/components/ui/button";

export default function NotFoundScreen() {
  const router = useRouter();
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <MessageScreen body="This link does not lead anywhere in AddOne." title="Page not found">
        <Button label="Go to Home" onPress={() => router.replace("/")} />
      </MessageScreen>
    </>
  );
}
