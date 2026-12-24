import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Linking from "expo-linking";
import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";

import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
import { widgetBoard, widgetsNext, widgetTimeline } from "@/lib/home-widget";
import { failures } from "@/lib/observability";
import { useBoardStyle } from "@/store/board-style";
import { addOneWidgets } from "@/widgets/addone-widgets";

/** While nothing changes, how often the widgets hear that the board is still as they show it. */
const SAME_AGAIN_MS = 10 * 60_000;

/** Whose boards the widgets hold, for the next start of the app: the account's id, or "" for nobody's. */
const OWNER_KEY = "addone.widgets.owner";

/** Shows the first board. A new widget starts with it, so the list offers it too, as a way back. */
const AUTOMATIC = { name: "Automatic", value: "Automatic" };

/**
 * Hands the boards to the Home Screen widgets whenever they change, and once more when the app closes.
 * It uses the boards as they confirmed themselves, without a check-in that is still on its way.
 */
export function HomeWidgetSync() {
  const { mode, status, user } = useAuth();
  const owner = user?.id ?? "";
  const { devices, hasLoaded } = useDevices();
  const graphite = useBoardStyle((state) => state.graphite);
  const last = useRef<{ at: number; boards: string; habits: string; owner?: string }>({ at: 0, boards: "", habits: "" });

  const publish = useCallback(
    (force: boolean) => {
      const next = widgetsNext({ hasLoaded, keptOwner: last.current.owner, mode, owner, status });
      if (next === "leave") return;

      try {
        const now = new Date();
        const boards = next === "empty" ? [] : devices;
        const sample = mode === "demo";
        const shown = JSON.stringify([graphite, boards.map((device) => widgetBoard(device, now, sample ? null : now))]);
        if (shown === last.current.boards && !force && now.getTime() - last.current.at < SAME_AGAIN_MS) return;

        const moments = widgetTimeline(boards, { graphite, link: Linking.createURL("/"), now, sample });
        const habits = JSON.stringify(boards.map(({ id, name }) => [id, name]));
        for (const { style, widget } of addOneWidgets) {
          if (habits !== last.current.habits) {
            widget.setConfigurationParameterEnum("habit", boards.length > 0 ? [AUTOMATIC, ...boards.map(({ id, name }) => ({ name, value: id }))] : undefined);
          }
          widget.updateTimeline(moments.map(({ content, date }) => ({ date, props: { ...content, style } })));
        }
        if (owner !== last.current.owner) {
          AsyncStorage.setItem(OWNER_KEY, owner).catch((error) => failures.note(error, "widget"));
        }
        last.current = { at: now.getTime(), boards: shown, habits, owner };
      } catch (error) {
        failures.note(error, "widget");
      }
    },
    [devices, graphite, hasLoaded, mode, owner, status],
  );

  useEffect(() => publish(false), [publish]);

  const latest = useRef(publish);
  useEffect(() => {
    latest.current = publish;
  }, [publish]);

  // The app may start as someone else than the widgets were last written for.
  useEffect(() => {
    AsyncStorage.getItem(OWNER_KEY)
      .then((kept) => {
        if (kept === null || last.current.owner !== undefined) return;
        last.current.owner = kept;
        latest.current(false);
      })
      .catch((error) => failures.note(error, "widget"));
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") publish(true);
    });
    return () => subscription.remove();
  }, [publish]);

  return null;
}
