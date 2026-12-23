import { Href, useRouter } from "expo-router";
import { StudioBack } from "@/components/app/studio-controls";

export function HeaderBackButton({ fallbackHref }: { fallbackHref: Href }) {
  const router = useRouter();
  return <StudioBack onPress={() => (router.canGoBack() ? router.back() : router.replace(fallbackHref))} />;
}
