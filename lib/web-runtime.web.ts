import { setWasmUrl } from "@lottiefiles/dotlottie-react";

import { WEB_BASE_PATH } from "@/lib/web-app";
import "@/lib/web-back-guard";

// The Lottie player would otherwise fetch its WebAssembly file from a public CDN.
// web/app/build.mjs copies it next to the app, so nothing loads from other hosts.
setWasmUrl(`${WEB_BASE_PATH}/vendor/dotlottie-player.wasm`);

const isTyping = () => Boolean(document.activeElement?.matches("input, textarea"));

// The on-screen keyboard makes the visible part of the page shorter, and react-native-web would
// report that as a smaller window: every screen would lay itself out again, some as if the phone
// were turned on its side, and the field in use would jump. Only a new width is a new window.
let windowWidth = window.innerWidth;
window.visualViewport?.addEventListener(
  "resize",
  (event) => {
    if (isTyping() && window.innerWidth === windowWidth && window.matchMedia("(pointer: coarse)").matches) {
      event.stopImmediatePropagation();
      return;
    }
    windowWidth = window.innerWidth;
  },
  { capture: true },
);

// An iPhone moves the whole page up for its keyboard and sometimes leaves it there.
// Every screen scrolls inside itself, so the page belongs at the top once no field is in use.
document.addEventListener("focusout", () => {
  setTimeout(() => {
    if (!isTyping() && (window.scrollX !== 0 || window.scrollY !== 0)) {
      window.scrollTo(0, 0);
    }
  }, 100);
});

// Safari pushes the whole page up when a tap opens the keyboard, even for a field that stays in
// view above it. The two sign-in fields sit high on the screen: giving them the focus here, during
// the tap, opens the keyboard and leaves the page where it is. Lower fields keep Safari's push.
const SIGN_IN_FIELD = "input[autocomplete=email], input[autocomplete=one-time-code]";
let touchStart: { x: number; y: number; time: number } | null = null;
document.addEventListener(
  "touchstart",
  (event) => {
    const touch = event.touches.length === 1 ? event.touches[0] : null;
    touchStart = touch && { x: touch.clientX, y: touch.clientY, time: event.timeStamp };
  },
  { capture: true, passive: true },
);
document.addEventListener(
  "touchend",
  (event) => {
    const field = event.target;
    const start = touchStart;
    touchStart = null;
    if (!start || !(field instanceof HTMLElement) || !field.matches(SIGN_IN_FIELD) || isTyping()) {
      return;
    }
    const touch = event.changedTouches[0];
    const isTap = Math.hypot(touch.clientX - start.x, touch.clientY - start.y) < 10 && event.timeStamp - start.time < 400;
    if (!isTap || field.getBoundingClientRect().bottom > window.innerHeight * 0.45) {
      return;
    }
    event.preventDefault();
    field.focus({ preventScroll: true });
  },
  { capture: true, passive: false },
);
