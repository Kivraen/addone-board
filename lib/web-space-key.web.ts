// react-native-web presses switches, check boxes, choices and tabs with Enter only.
// People and screen readers use the space bar for them.

const PRESSED_WITH_SPACE = "[role=switch], [role=checkbox], [role=radio], [role=tab]";

document.addEventListener(
  "keydown",
  (event) => {
    if (event.key !== " " || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    // The browser itself does this for a real button.
    if (!(target instanceof HTMLElement) || target.tagName === "BUTTON" || !target.matches(PRESSED_WITH_SPACE)) return;
    // Otherwise the page scrolls.
    event.preventDefault();
    if (!event.repeat) target.click();
  },
  { capture: true },
);
