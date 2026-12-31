import { LinearGradient } from "expo-linear-gradient";
import { StatusBar } from "expo-status-bar";
import { PropsWithChildren, ReactNode, type Ref, type RefObject, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  ScrollViewProps,
  StyleProp,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
  ViewProps,
  ViewStyle, type ViewInstance, type ScrollViewInstance } from "react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { useAnimatedRef } from "react-native-reanimated";
import { Edge, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { StudioTitle } from "@/components/app/studio-controls";
import { BAR_HEIGHT, DrawnPageBar, NativePageBar, type PageBar, TAB_TOP, type TabTop, TabTopBar, TopEdge, useTabRow, WIDE_BAR_HEIGHT } from "@/components/layout/page-bar";
import { PageScroll } from "@/components/layout/page-scroll";
import { Shows } from "@/components/ui/shows";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { HAS_NATIVE_BAR } from "@/lib/page-bar-options";
import { shortPull } from "@/lib/short-pull";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";

const IS_IOS = process.env.EXPO_OS === "ios";
const DEFAULT_SAFE_AREA_EDGES: Edge[] = ["top", "right", "bottom", "left"];

interface ScreenFrameProps extends PropsWithChildren {
  /** The way back, the title and the page's action. It stays while the page scrolls. */
  bar?: PageBar;
  backgroundLayer?: ReactNode;
  bottomOverlay?: ReactNode;
  bottomInset?: number;
  /**
   * A bar pinned under the content that takes its own space, so nothing scrolls behind it.
   * Use it for a step's action button; `bottomOverlay` floats over the content instead.
   */
  footer?: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
  contentMaxWidth?: number;
  header?: ReactNode;
  safeAreaEdges?: Edge[];
  scroll?: boolean;
}

function ScreenBackdrop() {
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}>
      <LinearGradient
        colors={["#1A1D20", theme.colors.bgBase, theme.colors.bgCanvas]}
        locations={[0,0.38,1]}
        end={{ x: 0.38, y: 1 }}
        start={{ x: 0, y: 0 }}
        style={{ flex: 1 }}
      />
    </View>
  );
}

/**
 * The same light as `ScreenBackdrop`, without a view of its own. iOS finds the list that scrolls
 * under its bar only where nothing comes before it.
 */
function backdropImage(width: number, height: number) {
  const degrees = 180 - (Math.atan2(0.38 / width, 1 / height) * 180) / Math.PI;
  // From corner to corner a CSS gradient is this much longer.
  const longer = 1.38 / (1 + 0.38 * 0.38);
  return `linear-gradient(${degrees.toFixed(2)}deg, #1A1D20 0%, ${theme.colors.bgBase} ${(38 / longer).toFixed(2)}%, ${theme.colors.bgCanvas} 100%)`;
}

function ScreenShell({
  children,
  safeAreaEdges,
  backgroundLayer,
  underNativeBar = false,
}: PropsWithChildren<{ safeAreaEdges?: Edge[]; backgroundLayer?: ReactNode; underNativeBar?: boolean }>) {
  const { height, width } = useWindowDimensions();
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bgBase, experimental_backgroundImage: underNativeBar ? backdropImage(width, height) : undefined }}>
      <StatusBar style="light" />
      {/* In a browser the page is one plain surface with the status bar above it and the navigation beside it. */}
      {process.env.EXPO_OS === "web" || underNativeBar ? null : <ScreenBackdrop />}
      {backgroundLayer ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}>
          {backgroundLayer}
        </View>
      ) : null}
      <SafeAreaView edges={safeAreaEdges} style={{ flex: 1, backgroundColor: "transparent" }}>
        {children}
      </SafeAreaView>
    </View>
  );
}

function PageWidth({ children, fill, maxWidth = theme.layout.maxContentWidth, ref }: PropsWithChildren<{ fill?: boolean; maxWidth?: number; ref?: Ref<ViewInstance> }>) {
  return (
    <View ref={ref} style={{ width: "100%", maxWidth, alignSelf: "center", flex: fill ? 1 : undefined }}>
      {children}
    </View>
  );
}

const withoutTop = (edges: Edge[] = DEFAULT_SAFE_AREA_EDGES) => edges.filter((edge) => edge !== "top");

/** How much of the page is under its bar, and the room that a drawn one needs at the page's top. */
function useBar(bar: PageBar | undefined, top: number) {
  const nativeHeight = useContext(HeaderHeightContext) ?? 0;
  const wide = isWideWebLayout(useWindowDimensions().width);
  const height = wide ? WIDE_BAR_HEIGHT : BAR_HEIGHT;
  const isNative = Boolean(bar) && HAS_NATIVE_BAR;
  return { covered: !bar ? 0 : isNative ? nativeHeight : top + height, isNative, titleRoom: bar && !isNative ? height : 0, wide };
}

function Bar({ bar, inset, maxWidth = theme.layout.maxContentWidth, titleShown, top }: { bar: PageBar; inset: number; maxWidth?: number; titleShown: boolean; top: number }) {
  if (HAS_NATIVE_BAR) return <NativePageBar bar={bar} titleShown={titleShown} />;
  return <DrawnPageBar bar={bar} inset={inset} maxWidth={maxWidth} titleShown={titleShown} top={top} />;
}

interface ScreenViewProps extends PropsWithChildren {
  bar?: PageBar;
  /** The title is large in the page. Otherwise it is in the bar from the start: nothing scrolls away here. */
  largeTitle?: boolean;
  backgroundLayer?: ReactNode;
  bottomOverlay?: ReactNode;
  bottomInset?: number;
  footer?: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
  contentMaxWidth?: number;
  header?: ReactNode;
  safeAreaEdges?: Edge[];
  style?: StyleProp<ViewStyle>;
}

export function ScreenView({
  bar,
  children,
  header,
  backgroundLayer,
  bottomOverlay,
  bottomInset,
  contentContainerStyle,
  contentMaxWidth,
  footer,
  largeTitle = false,
  safeAreaEdges,
  style,
}: ScreenViewProps) {
  const contentBottomInset = bottomOverlay
    ? Math.max(bottomInset ?? 0, theme.layout.tabScrollBottom)
    : bottomInset ?? theme.layout.scrollBottom;

  const isWide = isWideWebLayout(useWindowDimensions().width);
  const inset = bar && isWide ? WIDE_PAGE.contentContainerStyle.paddingHorizontal : theme.layout.pagePadding;
  const top = bar ? (isWide ? WIDE_PAGE.contentContainerStyle.paddingTop : 8) : theme.layout.scrollTop;
  const { covered, isNative } = useBar(bar, top);

  return (
    <ScreenShell backgroundLayer={backgroundLayer} safeAreaEdges={isNative ? withoutTop(safeAreaEdges) : safeAreaEdges}>
      {bar ? <Bar bar={bar} inset={inset} maxWidth={contentMaxWidth} titleShown={!largeTitle} top={top} /> : null}
      <KeyboardAvoidingView
        behavior={IS_IOS ? "padding" : undefined}
        keyboardVerticalOffset={IS_IOS ? 8 : 0}
        style={[{ flex: 1 }, style]}
      >
        <View
          style={{
            flex: 1,
            paddingHorizontal: inset,
            paddingTop: !bar ? top : covered + (isNative ? 8 : isWide ? 24 : 12),
            paddingBottom: contentBottomInset,
          }}
        >
          <PageWidth fill maxWidth={contentMaxWidth}>
            {bar && largeTitle && !isWide ? (
              <View style={{ marginBottom: theme.layout.underTitle, paddingTop: isNative ? 0 : 6 }}>
                <StudioTitle title={bar.title} />
              </View>
            ) : null}
            {header ? <View style={{ marginBottom: theme.spacing[16] }}>{header}</View> : null}
            <View style={[{ flex: 1 }, contentContainerStyle]}>{children}</View>
          </PageWidth>
        </View>
        {footer}
        {bottomOverlay ? (
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              right: 0,
              bottom: 0,
              left: 0,
            }}
          >
            {bottomOverlay}
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </ScreenShell>
  );
}

// How much stays free under the field in use, for its hint.
const FIELD_ROOM = 44;
// Above a bar with buttons there is less of it.
const FIELD_ROOM_ABOVE_BAR = 12;

/**
 * iOS keeps only the line being typed above its keyboard. This brings up the whole field and its
 * hint, together with the keyboard, and again when a field of several lines grows. With a bar above
 * the keyboard the page itself gets shorter, and its own end is the limit.
 */
function useWholeFieldAboveKeyboard(active: boolean, hasBar: boolean, /** What the top of the screen covers. */ covered: number) {
  const scroll = useRef<ScrollViewInstance>(null);
  const content = useRef<ViewInstance>(null);
  const offset = useRef(0);
  const keyboardTop = useRef<number | null>(null);

  const reveal = useCallback(() => {
    const top = keyboardTop.current;
    if (!active || top === null) return;
    const field = TextInput.State.currentlyFocusedInput();
    const page = content.current;
    if (!field || !page) return;
    // Measured within the page, so it doesn't matter how far iOS has already scrolled.
    const revealAbove = (limit: number, room: number) =>
      field.measureLayout(
        page,
        (_x, y, _width, height) => {
          page.measureInWindow((_pageX, pageY) => {
            const pageTop = pageY + offset.current;
            const wanted = Math.min(pageTop + y - Math.max(100, covered + 24), pageTop + y + height + room - limit);
            if (wanted > offset.current + 1) scroll.current?.scrollTo({ animated: true, y: wanted });
          });
        },
        () => undefined,
      );
    if (!hasBar) return revealAbove(top, FIELD_ROOM);
    scroll.current?.measureInWindow((_x, y, _width, height) => revealAbove(y + height, FIELD_ROOM_ABOVE_BAR));
  }, [active, covered, hasBar]);

  useEffect(() => {
    if (!active) return;
    const shown = Keyboard.addListener("keyboardWillShow", (event) => {
      keyboardTop.current = event.endCoordinates.screenY;
      reveal();
    });
    // A tap makes iOS scroll as well, which can cancel ours. This does nothing if the field is in place.
    const settled = Keyboard.addListener("keyboardDidShow", reveal);
    const hidden = Keyboard.addListener("keyboardWillHide", () => {
      keyboardTop.current = null;
    });
    return () => {
      shown.remove();
      settled.remove();
      hidden.remove();
    };
  }, [active, reveal]);

  return { content, offset, reveal, scroll };
}

interface ScreenScrollViewProps extends Omit<ScrollViewProps, "contentContainerStyle"> {
  /** The way back, the title and the page's action. It stays while the page scrolls under it. */
  bar?: PageBar;
  /** The title and the button of People and Profile, in place of `bar`. */
  tabTop?: TabTop;
  /** Puts the page at a height at once, with its title as it is there: for a page that opens in the middle. */
  putAt?: RefObject<((y: number) => void) | null>;
  /** For a page without a bar: scrolled, it fades out in this color, its own, below the top of the screen. */
  fadesInto?: string;
  /** Pulled past its ends, the page follows the finger only a little. */
  pullsShort?: boolean;
  /** Off for a page that scrolls to its field itself: two scrolls at once would fight. */
  keepsFieldVisible?: boolean;
  backgroundLayer?: ReactNode;
  bottomOverlay?: ReactNode;
  bottomInset?: number;
  footer?: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
  contentMaxWidth?: number;
  header?: ReactNode;
  safeAreaEdges?: Edge[];
}

export const ScreenScrollView = forwardRef<ScrollViewInstance, ScreenScrollViewProps>(function ScreenScrollView(
  {
    bar,
    children,
    header,
    backgroundLayer,
    bottomOverlay,
    bottomInset,
    contentContainerStyle,
    contentMaxWidth,
    fadesInto,
    footer,
    keepsFieldVisible = true,
    keyboardDismissMode = "interactive",
    keyboardShouldPersistTaps = "handled",
    pullsShort = false,
    putAt,
    safeAreaEdges,
    showsVerticalScrollIndicator = false,
    tabTop,
    ...scrollViewProps
  },
  ref,
) {
  const contentBottomInset = bottomOverlay
    ? Math.max(bottomInset ?? 0, theme.layout.tabScrollBottom)
    : bottomInset ?? theme.layout.scrollBottom;

  const { width: windowWidth } = useWindowDimensions();
  const own = StyleSheet.flatten(contentContainerStyle) ?? {};
  const top = tabTop ? TAB_TOP : typeof own.paddingTop === "number" ? own.paddingTop : bar && !isWideWebLayout(windowWidth) ? 8 : theme.layout.scrollTop;
  const inset = typeof own.paddingHorizontal === "number" ? own.paddingHorizontal : theme.layout.pagePadding;
  const { covered, isNative, titleRoom, wide } = useBar(bar, top);
  // Where the page's own heading ends. Once the bar covers it, the bar has the title.
  const headingHeight = useRef(0);
  const [titleShown, setTitleShown] = useState(false);
  const tabRow = useTabRow();
  const [scrolled, setScrolled] = useState(false);
  const [isPut, setIsPut] = useState(false);
  const [puts, setPuts] = useState(0);
  const followHeading = () => {
    if (tabTop) {
      setScrolled(offset.current > 4);
      setTitleShown(offset.current > headingHeight.current - 10);
    }
    if (fadesInto) setScrolled(offset.current > 4);
    if (!bar) return;
    const end = top + (bar.headingEnd === undefined ? headingHeight.current : titleRoom + bar.headingEnd);
    // Under a drawn bar the heading is gone at its edge. The system's lets it shine through, so it has to be past the small title.
    setTitleShown(end > top && offset.current + covered > end + (isNative ? 26 : -8));
    if (isNative) setScrolled(offset.current + covered > 4);
  };

  // iOS insets the scroll content itself, so let the page run under the home indicator
  // instead of cutting it off in a hard line above it.
  const scrollsUnderHomeIndicator =
    IS_IOS && !footer && (scrollViewProps.contentInsetAdjustmentBehavior ?? "automatic") === "automatic";
  // The page keeps its size and makes room at its end, in step with the keyboard. Only a bar at the
  // bottom has to be lifted above it.
  const liftsForKeyboard = Boolean(footer || bottomOverlay);
  const { content, offset, reveal, scroll } = useWholeFieldAboveKeyboard(IS_IOS && keepsFieldVisible, liftsForKeyboard, covered);
  useImperativeHandle(ref, () => scroll.current as ScrollViewInstance, [scroll]);
  const page = useAnimatedRef<ScrollViewInstance>();
  const setScroller = useCallback(
    (scroller: ScrollViewInstance | null) => {
      scroll.current = scroller;
      if (scroller) page(scroller);
    },
    [page, scroll],
  );
  const pageScroll = useMemo(() => ({ offset, page }), [offset, page]);
  useImperativeHandle(
    putAt,
    () => (y: number) => {
      scroll.current?.scrollTo({ animated: false, y });
      offset.current = y;
      setIsPut(true);
      setPuts((count) => count + 1);
      followHeading();
      // The scroll event that follows says the same again.
      setTimeout(() => setIsPut(false), 80);
    },
  );
  const [ends, setEnds] = useState({ content: 0, page: 0 });
  const isShort = IS_IOS && pullsShort;
  const y = useRef(new Animated.Value(0)).current;
  const onScroll = useRef<ScrollViewProps["onScroll"]>(undefined);
  onScroll.current = (event) => {
    offset.current = event.nativeEvent.contentOffset.y;
    followHeading();
    scrollViewProps.onScroll?.(event);
  };
  // Runs beside the app's own code, so that the page never lags behind the finger.
  const followShort = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y } } }], { listener: (event: Parameters<NonNullable<ScrollViewProps["onScroll"]>>[0]) => onScroll.current?.(event), useNativeDriver: true }),
    [y],
  );
  const { bottom: homeIndicator } = useSafeAreaInsets();
  // Nobody should scroll to see nothing: when only the empty end of a page doesn't fit, it gets shorter.
  const trimsEnd = isNative && scrollsUnderHomeIndicator;
  const left = ends.page - covered - homeIndicator - ends.content;
  const emptyEnd = trimsEnd && ends.content > 0 && ends.page > 0 && left >= 0 ? Math.min(contentBottomInset, Math.floor(left)) : contentBottomInset;
  const measureEnds = (next: Partial<typeof ends>) => {
    if (isShort || trimsEnd) setEnds((now) => ((next.content ?? now.content) === now.content && (next.page ?? now.page) === now.page ? now : { ...now, ...next }));
  };
  const end = Math.max(0, ends.content + emptyEnd - ends.page + (scrollsUnderHomeIndicator ? homeIndicator : 0));
  const holdsBack = useMemo(() => y.interpolate(shortPull(end)), [end, y]);
  const Scroller = (isShort ? Animated.ScrollView : ScrollView) as typeof ScrollView;
  const edges = isNative ? withoutTop(safeAreaEdges) : safeAreaEdges;
  const inside = <PageScroll.Provider value={pageScroll}>{children}</PageScroll.Provider>;
  const shellEdges = scrollsUnderHomeIndicator ? (edges ?? DEFAULT_SAFE_AREA_EDGES).filter((edge) => edge !== "bottom") : edges;

  return (
    <ScreenShell backgroundLayer={backgroundLayer} safeAreaEdges={shellEdges} underNativeBar={isNative}>
      {bar ? <Bar bar={bar} inset={inset} maxWidth={contentMaxWidth} titleShown={titleShown} top={top} /> : null}
      <KeyboardAvoidingView
        behavior={IS_IOS ? "padding" : undefined}
        enabled={liftsForKeyboard}
        keyboardVerticalOffset={IS_IOS ? 8 : 0}
        style={{ flex: 1 }}
      >
        <Scroller
          ref={setScroller}
          // A page that fits stays where it is. One that can be read anew must give way to the finger.
          alwaysBounceVertical={Boolean(scrollViewProps.refreshControl)}
          automaticallyAdjustKeyboardInsets={IS_IOS && !liftsForKeyboard}
          // "automatic" leaves a page that fits, and so doesn't move, under the bar.
          contentInsetAdjustmentBehavior={isNative ? "always" : "automatic"}
          contentContainerStyle={[
            {
              paddingHorizontal: theme.layout.pagePadding,
              paddingTop: top,
              paddingBottom: emptyEnd,
            },
            contentContainerStyle,
            tabTop ? { paddingTop: top } : null,
          ]}
          keyboardDismissMode={keyboardDismissMode}
          keyboardShouldPersistTaps={keyboardShouldPersistTaps}
          showsVerticalScrollIndicator={showsVerticalScrollIndicator}
          scrollEventThrottle={bar || tabTop ? 16 : undefined}
          {...scrollViewProps}
          onContentSizeChange={(contentWidth, contentHeight) => {
            scrollViewProps.onContentSizeChange?.(contentWidth, contentHeight);
            measureEnds({ content: contentHeight - emptyEnd });
            reveal();
          }}
          onLayout={(event) => {
            scrollViewProps.onLayout?.(event);
            measureEnds({ page: event.nativeEvent.layout.height });
            // The bar was lifted, or grew by a message.
            if (liftsForKeyboard) reveal();
          }}
          onScroll={isShort ? followShort : (event) => onScroll.current?.(event)}
        >
          <PageWidth maxWidth={contentMaxWidth} ref={content}>
            {tabTop ? (
              <View
                onLayout={(event) => {
                  headingHeight.current = event.nativeEvent.layout.height;
                }}
                style={{ minHeight: tabRow, justifyContent: "center" }}
              >
                <StudioTitle title={tabTop.title} />
              </View>
            ) : null}
            {bar ? (
              <View
                onLayout={(event) => {
                  headingHeight.current = event.nativeEvent.layout.height;
                }}
                style={{ paddingTop: titleRoom, marginBottom: isNative && !bar.title ? 0 : wide ? theme.layout.underWideTitle : theme.layout.underTitle }}
              >
                {/* A wide window has it in the bar. */}
                {bar.title && bar.headingEnd === undefined && !wide ? (
                  <View style={{ paddingTop: titleRoom > 0 ? 18 : 0 }}>
                    <StudioTitle title={bar.title} />
                  </View>
                ) : null}
              </View>
            ) : null}
            {header ? <View style={{ marginBottom: theme.spacing[16] }}>{header}</View> : null}
            {isShort ? <Animated.View style={{ transform: [{ translateY: holdsBack }] }}>{inside}</Animated.View> : inside}
          </PageWidth>
        </Scroller>
        {fadesInto ? (
          <Shows on={scrolled} style={{ position: "absolute", top: 0, left: 0, right: 0, height: 26 }}>
            <LinearGradient colors={[fadesInto, withAlpha(fadesInto, 0)]} style={{ flex: 1 }} />
          </Shows>
        ) : null}
        {isNative ? <TopEdge height={covered} on={scrolled} /> : null}
        {tabTop ? <TabTopBar atOnce={isPut} puts={puts} scrolled={scrolled} titleShown={titleShown} top={tabTop} /> : null}
        {footer}
        {bottomOverlay ? (
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              right: 0,
              bottom: 0,
              left: 0,
            }}
          >
            {bottomOverlay}
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </ScreenShell>
  );
});

export function ScreenSection({ children, style, ...props }: PropsWithChildren<ViewProps>) {
  return (
    <View style={[{ gap: theme.layout.sectionGap }, style]} {...props}>
      {children}
    </View>
  );
}

export function ScreenFrame({
  bar,
  children,
  header,
  scroll = false,
  bottomOverlay,
  bottomInset,
  contentContainerStyle,
  contentMaxWidth,
  footer,
  safeAreaEdges,
}: ScreenFrameProps) {
  if (scroll) {
    return (
      <ScreenScrollView
        bar={bar}
        bottomInset={bottomInset}
        bottomOverlay={bottomOverlay}
        contentContainerStyle={contentContainerStyle}
        contentMaxWidth={contentMaxWidth}
        footer={footer}
        header={header}
        safeAreaEdges={safeAreaEdges}
      >
        {children}
      </ScreenScrollView>
    );
  }

  return (
    <ScreenView
      bar={bar}
      bottomInset={bottomInset}
      bottomOverlay={bottomOverlay}
      contentContainerStyle={contentContainerStyle}
      contentMaxWidth={contentMaxWidth}
      footer={footer}
      header={header}
      safeAreaEdges={safeAreaEdges}
    >
      {children}
    </ScreenView>
  );
}
