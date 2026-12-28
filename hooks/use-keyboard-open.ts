import { useEffect, useState } from "react";
import { Keyboard } from "react-native";

/** Whether the phone's keyboard covers part of the page. Never in a browser. */
export function useKeyboardOpen() {
  const [isOpen, setOpen] = useState(false);
  useEffect(() => {
    // iPhones say it beforehand, so what depends on it moves together with the keyboard.
    const isIos = process.env.EXPO_OS === "ios";
    const shown = Keyboard.addListener(isIos ? "keyboardWillShow" : "keyboardDidShow", () => setOpen(true));
    const hidden = Keyboard.addListener(isIos ? "keyboardWillHide" : "keyboardDidHide", () => setOpen(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return isOpen;
}
