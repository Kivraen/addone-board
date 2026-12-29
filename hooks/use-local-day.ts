import { useEffect, useState } from "react";
import { AppState } from "react-native";

const dayOf = (at: Date) => `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`;

/** The day on this phone or computer. What depends on it draws itself again after midnight, also when the app slept through it. */
export function useLocalDay() {
  const [day, setDay] = useState(() => dayOf(new Date()));
  useEffect(() => {
    const now = new Date();
    const timer = setTimeout(() => setDay(dayOf(new Date())), new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 1_000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setDay(dayOf(new Date()));
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [day]);
  return day;
}
