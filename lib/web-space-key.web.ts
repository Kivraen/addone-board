// react-native-web presses switches, check boxes, choices and tabs with Enter only.
// People and screen readers use the space bar for them. And it leaves Enter on a link to the
// browser, which does nothing for a link that is not an <a>.

const PRESSED_WITH_SPACE = "[role=switch], [role=checkbox], [role=radio], [role=tab]";
const PRESSED_WITH_ENTER = "[role=link]:not(a)";

document.addEventListener(
  "keydown",
  (event) => {
    if ((event.key !== " " && event.key !== "Enter") || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    // The browser itself does this for a real button.
    if (!(target instanceof HTMLElement) || target.tagName === "BUTTON" || !target.matches(event.key === " " ? PRESSED_WITH_SPACE : PRESSED_WITH_ENTER)) return;
    // Otherwise the page scrolls.
    event.preventDefault();
    if (!event.repeat) target.click();
  },
  { capture: true },
);
