import { useNavigation } from "expo-router/react-navigation";
import { useEffect } from "react";

/**
 * Turns off the iPhone's swipe back while a page holds unsaved work. The swipe closes the page
 * before any question can be asked, and for a page inside a group it closes the whole group.
 */
export function useSwipeBackLock(locked: boolean) {
  const navigation = useNavigation();
  useEffect(() => {
    if (!locked || process.env.EXPO_OS !== "ios") return;
    // Every group around it: the swipe works from anywhere on the page, for each of them.
    const pages: (typeof navigation)[] = [];
    for (let page: typeof navigation | undefined = navigation; page; page = page.getParent()) pages.push(page);
    pages.forEach((page) => page.setOptions({ gestureEnabled: false }));
    return () => pages.forEach((page) => page.setOptions({ gestureEnabled: true }));
  }, [locked, navigation]);
}
