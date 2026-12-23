import { Linking } from "react-native";

import { MessageScreen } from "@/components/app/message-screen";
import { Button } from "@/components/ui/button";

const FALLBACK_MESSAGE = "Install the latest version to keep using AddOne.";

type ReleaseGateScreenProps = {
  appStoreUrl: string | null;
  message: string | null;
};

export function ReleaseGateScreen({ appStoreUrl, message }: ReleaseGateScreenProps) {
  return (
    <MessageScreen body={message ?? FALLBACK_MESSAGE} title="Update AddOne">
      {appStoreUrl ? <Button label="Open the App Store" onPress={() => void Linking.openURL(appStoreUrl)} /> : null}
    </MessageScreen>
  );
}
