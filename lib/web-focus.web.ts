// Where the keyboard goes back to after a question or a page is closed.

const isPhone = () => window.matchMedia("(pointer: coarse)").matches;

let usesKeys = false;
document.addEventListener("keydown", () => (usesKeys = true), { capture: true });
document.addEventListener("pointerdown", () => (usesKeys = false), { capture: true });

/** On a phone the focus would open the on-screen keyboard again. */
const opensKeyboard = (element: HTMLElement) => isPhone() && element.matches("input, textarea");

const isLost = () => {
  const active = document.activeElement;
  return !active || active === document.body || !active.checkVisibility();
};

/** Gives `element` the focus back, unless it is gone or the person is somewhere else already. */
export function returnFocus(element: Element | null | undefined) {
  if (!(element instanceof HTMLElement) || !element.isConnected || !element.checkVisibility()) return;
  if (element === document.body || element.closest("[inert]") || opensKeyboard(element) || !isLost()) return;
  element.focus({ preventScroll: true });
  if (usesKeys) return;
  // Browsers draw the focus ring after any focus a script sets. With a mouse it looks like a mistake.
  const outline = element.style.outline;
  element.style.outline = "none";
  const restore = () => {
    element.style.outline = outline;
    element.removeEventListener("blur", restore);
    document.removeEventListener("keydown", restore, { capture: true });
  };
  element.addEventListener("blur", restore);
  document.addEventListener("keydown", restore, { capture: true });
}
