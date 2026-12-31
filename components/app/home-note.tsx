import { type ReactNode, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Text, View, type ViewInstance, useWindowDimensions } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { PageScroll } from "@/components/layout/page-scroll";
import { Swap } from "@/components/ui/swap";
import { EASE_BOTH, MOTION, timing } from "@/lib/motion";

export type Note = { isError: boolean; text: string };

/** Nobody can read what is gone sooner. */
const STAYS = 1_600;

/** A note that has come stays long enough to be read. `of`: the board it is about. With another board it leaves at once. */
export function useReadableNote(note: Note | null, of: string) {
  const [shown, setShown] = useState<{ note: Note | null; of: string; since: number }>({ note, of, since: 0 });
  const isSame = shown.of === of && shown.note?.text === note?.text && shown.note?.isError === note?.isError;
  const waits = !note && !!shown.note && shown.of === of ? shown.since + STAYS - Date.now() : 0;
  if (!isSame && waits <= 0) setShown({ note, of, since: Date.now() });
  useEffect(() => {
    if (waits <= 0) return;
    const timer = setTimeout(() => setShown({ note: null, of, since: 0 }), waits);
    return () => clearTimeout(timer);
    // Counted once, from when it should go.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSame, of, waits > 0]);
  return waits > 0 ? shown.note : note;
}

/** The words. Others take their place once they are gone: two texts over each other can't be read. */
export function NoteText({ note }: { note: Note }) {
  return (
    <Swap id={`${note.isError} ${note.text}`} isWide>
      <Text style={{ fontSize: 15, lineHeight: 21, color: note.isError ? "#F5897D" : "#ADAFB4" }}>{note.text}</Text>
    </Swap>
  );
}

/** Between it and what stands above and below. */
const ABOVE = 10;
const BELOW = 16;

export type NotePlace = { /** How far it has come, 0 to 1. */ at: SharedValue<number>; /** The height of its words. */ height: SharedValue<number> };

export function useNotePlace(isThere: boolean): NotePlace {
  return { at: useSharedValue(isThere ? 1 : 0), height: useSharedValue(0) };
}

/** What a note needs between my numbers and what comes after them. */
export function roomOf(height: number) {
  "worklet";
  return height > 0 ? ABOVE + height + BELOW : 0;
}

/**
 * What went wrong after a tap must be seen: where it would stand under the tabs (a small iPhone with several boards),
 * a page that is at its top goes up by what is missing, and back when the note leaves. One that a finger has moved stays.
 */
function useStaysInSight(isWanted: boolean, words: RefObject<ViewInstance | null>, covered: number) {
  const scroller = useContext(PageScroll);
  const { height: windowHeight } = useWindowDimensions();
  const reduced = useReducedMotion();
  const latest = useRef({ covered, reduced, windowHeight });
  latest.current = { covered, reduced, windowHeight };
  useEffect(() => {
    if (!isWanted || !scroller) return;
    let putAt: number | null = null;
    // Once the page has made room for it.
    const timer = setTimeout(() => {
      words.current?.measureInWindow((_x, y, _width, height) => {
        const missing = Math.ceil(y + height + BELOW - (latest.current.windowHeight - latest.current.covered));
        if (height === 0 || missing <= 0 || Math.abs(scroller.offset.current) > 1) return;
        putAt = missing;
        scroller.page.current?.scrollTo({ animated: !latest.current.reduced, y: missing });
      });
    }, MOTION.arrive + 40);
    return () => {
      clearTimeout(timer);
      if (putAt !== null && Math.abs(scroller.offset.current - putAt) <= 1) scroller.page.current?.scrollTo({ animated: !latest.current.reduced, y: 0 });
    };
  }, [isWanted, scroller, words]);
}

/**
 * A note in the air below my numbers. It never moves them. Where that air is too low for it, what comes after glides
 * down first (`NoteRoom`), and it fades in there. It is gone before the room closes again.
 */
export function NoteInAir({ covered, note, place, side }: { /** So much of the window's end lies under the tabs. */ covered: number; note: Note | null; place: NotePlace; side: number }) {
  const { at, height } = place;
  const words = useRef<ViewInstance>(null);
  useStaysInSight(!!note?.isError, words, covered);
  const reduced = useReducedMotion();
  const [last, setLast] = useState(note);
  if (note && note !== last) setLast(note);
  const isThere = !!note;
  const isFirst = useRef(true);
  useLayoutEffect(() => {
    // What is there from the start is just there.
    if (isFirst.current) {
      isFirst.current = false;
      return;
    }
    at.value = withTiming(isThere ? 1 : 0, timing(isThere ? MOTION.arrive : MOTION.arrive - 90, reduced, EASE_BOTH));
    if (isThere) return;
    const gone = setTimeout(() => {
      height.value = 0;
      setLast(null);
    }, MOTION.arrive + 60);
    return () => clearTimeout(gone);
  }, [at, height, isThere, reduced]);
  const showing = useAnimatedStyle(() => ({ opacity: Math.max(0, (at.value - 0.7) / 0.3) }));
  if (!last) return null;
  return (
    <Animated.View
      accessibilityElementsHidden={!isThere}
      aria-hidden={!isThere || undefined}
      importantForAccessibility={isThere ? "auto" : "no-hide-descendants"}
      onLayout={({ nativeEvent: { layout } }) => {
        height.value = layout.height;
      }}
      pointerEvents="none"
      style={[{ position: "absolute", top: ABOVE, left: side, right: side }, showing]}
    >
      <View ref={words}>
        <NoteText note={note ?? last} />
      </View>
    </Animated.View>
  );
}

/** What the air below my numbers (`air`, its height) lacks for the note. */
export function NoteRoom({ air, isOff, place: { at, height } }: { air: SharedValue<number>; /** The air grows itself. */ isOff: boolean; place: NotePlace }): ReactNode {
  const room = useAnimatedStyle(() => ({ height: isOff || air.value === 0 ? 0 : at.value * Math.max(0, roomOf(height.value) - air.value) }), [isOff]);
  return <Animated.View style={room} />;
}
