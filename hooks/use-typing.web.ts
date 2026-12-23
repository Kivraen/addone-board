import { useEffect, useState } from "react";

/** Whether a text field is in use on a touch screen, where the keyboard then covers part of the page. */
export function useTyping() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    let timer: number | undefined;
    // Later, so moving from one field to the next is no change.
    const read = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setTyping(Boolean(document.activeElement?.matches("input, textarea"))), 50);
    };
    document.addEventListener("focusin", read);
    document.addEventListener("focusout", read);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", read);
      document.removeEventListener("focusout", read);
    };
  }, []);
  return typing;
}
