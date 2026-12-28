import { LinearGradient } from "expo-linear-gradient";
import { StatusBar } from "expo-status-bar";
import { PropsWithChildren, ReactNode, type Ref, forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  ScrollViewProps,
  StyleProp,
  TextInput,
  View,
  ViewProps,
  ViewStyle, type ViewInstance, type ScrollViewInstance } from "react-native";
import { Edge, SafeAreaView } from "react-native-safe-area-context";

import { theme } from "@/constants/theme";

const IS_IOS = process.env.EXPO_OS === "ios";
const DEFAULT_SAFE_AREA_EDGES: Edge[] = ["top", "right", "bottom", "left"];

interface ScreenFrameProps extends PropsWithChildren {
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

function ScreenShell({
  children,
  safeAreaEdges,
  backgroundLayer,
}: PropsWithChildren<{ safeAreaEdges?: Edge[]; backgroundLayer?: ReactNode }>) {
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bgBase }}>
      <StatusBar style="light" />
      {/* In a browser the page is one plain surface with the status bar above it and the navigation beside it. */}
      {process.env.EXPO_OS === "web" ? null : <ScreenBackdrop />}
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

interface ScreenViewProps extends PropsWithChildren {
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
  children,
  header,
  backgroundLayer,
  bottomOverlay,
  bottomInset,
  contentContainerStyle,
  contentMaxWidth,
  footer,
  safeAreaEdges,
  style,
}: ScreenViewProps) {
  const contentBottomInset = bottomOverlay
    ? Math.max(bottomInset ?? 0, theme.layout.tabScrollBottom)
    : bottomInset ?? theme.layout.scrollBottom;

  return (
    <ScreenShell backgroundLayer={backgroundLayer} safeAreaEdges={safeAreaEdges}>
      <KeyboardAvoidingView
        behavior={IS_IOS ? "padding" : undefined}
        keyboardVerticalOffset={IS_IOS ? 8 : 0}
        style={[{ flex: 1 }, style]}
      >
        <View
          style={{
            flex: 1,
            paddingHorizontal: theme.layout.pagePadding,
            paddingTop: theme.layout.scrollTop,
            paddingBottom: contentBottomInset,
          }}
        >
          <PageWidth fill maxWidth={contentMaxWidth}>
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
function useWholeFieldAboveKeyboard(active: boolean, hasBar: boolean) {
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
            const wanted = Math.min(pageTop + y - 100, pageTop + y + height + room - limit);
            if (wanted > offset.current + 1) scroll.current?.scrollTo({ animated: true, y: wanted });
          });
        },
        () => undefined,
      );
    if (!hasBar) return revealAbove(top, FIELD_ROOM);
    scroll.current?.measureInWindow((_x, y, _width, height) => revealAbove(y + height, FIELD_ROOM_ABOVE_BAR));
  }, [active, hasBar]);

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
    children,
    header,
    backgroundLayer,
    bottomOverlay,
    bottomInset,
    contentContainerStyle,
    contentMaxWidth,
    footer,
    keepsFieldVisible = true,
    keyboardDismissMode = "interactive",
    keyboardShouldPersistTaps = "handled",
    safeAreaEdges,
    showsVerticalScrollIndicator = false,
    ...scrollViewProps
  },
  ref,
) {
  const contentBottomInset = bottomOverlay
    ? Math.max(bottomInset ?? 0, theme.layout.tabScrollBottom)
    : bottomInset ?? theme.layout.scrollBottom;

  // iOS insets the scroll content itself, so let the page run under the home indicator
  // instead of cutting it off in a hard line above it.
  const scrollsUnderHomeIndicator =
    IS_IOS && !footer && (scrollViewProps.contentInsetAdjustmentBehavior ?? "automatic") === "automatic";
  // The page keeps its size and makes room at its end, in step with the keyboard. Only a bar at the
  // bottom has to be lifted above it.
  const liftsForKeyboard = Boolean(footer || bottomOverlay);
  const { content, offset, reveal, scroll } = useWholeFieldAboveKeyboard(IS_IOS && keepsFieldVisible, liftsForKeyboard);
  useImperativeHandle(ref, () => scroll.current as ScrollViewInstance, [scroll]);
  const shellEdges = scrollsUnderHomeIndicator
    ? (safeAreaEdges ?? DEFAULT_SAFE_AREA_EDGES).filter((edge) => edge !== "bottom")
    : safeAreaEdges;

  return (
    <ScreenShell backgroundLayer={backgroundLayer} safeAreaEdges={shellEdges}>
      <KeyboardAvoidingView
        behavior={IS_IOS ? "padding" : undefined}
        enabled={liftsForKeyboard}
        keyboardVerticalOffset={IS_IOS ? 8 : 0}
        style={{ flex: 1 }}
      >
        <ScrollView
          ref={scroll}
          automaticallyAdjustKeyboardInsets={IS_IOS && !liftsForKeyboard}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[
            {
              paddingHorizontal: theme.layout.pagePadding,
              paddingTop: theme.layout.scrollTop,
              paddingBottom: contentBottomInset,
            },
            contentContainerStyle,
          ]}
          keyboardDismissMode={keyboardDismissMode}
          keyboardShouldPersistTaps={keyboardShouldPersistTaps}
          showsVerticalScrollIndicator={showsVerticalScrollIndicator}
          {...scrollViewProps}
          onContentSizeChange={(contentWidth, contentHeight) => {
            scrollViewProps.onContentSizeChange?.(contentWidth, contentHeight);
            reveal();
          }}
          onLayout={(event) => {
            scrollViewProps.onLayout?.(event);
            // The bar was lifted, or grew by a message.
            if (liftsForKeyboard) reveal();
          }}
          onScroll={(event) => {
            offset.current = event.nativeEvent.contentOffset.y;
            scrollViewProps.onScroll?.(event);
          }}
        >
          <PageWidth maxWidth={contentMaxWidth} ref={content}>
            {header ? <View style={{ marginBottom: theme.spacing[16] }}>{header}</View> : null}
            {children}
          </PageWidth>
        </ScrollView>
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
