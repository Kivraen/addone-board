import { createContext, type RefObject } from "react";
import type { ScrollViewInstance } from "react-native";
import type { AnimatedRef } from "react-native-reanimated";

/** The page something stands on, for what has to scroll it frame by frame, such as a row held at its edge. */
export const PageScroll = createContext<{ offset: RefObject<number>; page: AnimatedRef<ScrollViewInstance> } | null>(null);
