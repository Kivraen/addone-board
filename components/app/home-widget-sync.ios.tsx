import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Linking from "expo-linking";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { useAuth } from "@/hooks/use-auth";
import { useCheers } from "@/hooks/use-cheers";
import { useDevices } from "@/hooks/use-devices";
import { useNudges } from "@/hooks/use-nudges";
import { caseColorOf } from "@/lib/case-color";
import { widgetBoard, widgetsNext, widgetTimeline } from "@/lib/home-widget";
import { failures } from "@/lib/observability";
import { boardLabels } from "@/lib/owned-boards";
import { keptWidgetServer, type WidgetServer, widgetServer } from "@/lib/widget-server";
import { useCaseColors } from "@/store/case-color";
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
  const { devices: owned, hasLoaded, lastAnswerAt } = useDevices();
  const waiting = useCaseColors((state) => state.waiting);
  const devices = useMemo(() => owned.map((device) => ({ ...device, caseColor: caseColorOf(device, waiting) })), [owned, waiting]);
  const { cheers, isLoading: cheersLoading } = useCheers();
  const { isLoading: nudgesLoading, nudges } = useNudges();
  const friends = useMemo(
    () => ({ cheers: cheers.available ? cheers.received : [], nudges: nudges.available ? nudges.received : [] }),
    [cheers, nudges],
  );
  /** Undefined until the phone said whether it has a key for this person. */
  const [known, setKnown] = useState<{ owner: string; server: WidgetServer | null } | null>(null);
  const server = known?.owner === owner ? known.server : undefined;
  /** When the app came to the front, this time. */
  const front = useRef(Date.now());
  const away = useRef(false);
  const last = useRef<{ at: number; boards: string; habits: string; owner?: string }>({ at: 0, boards: "", habits: "" });

  const publish = useCallback(
    (force: boolean) => {
      const next = widgetsNext({ hasLoaded, keptOwner: last.current.owner, mode, owner, status });
      if (next === "leave") return;
      // Without them the widget would lose its nudge at each start of the app, and get it back a moment later.
      if (next === "boards" && !force && (cheersLoading || nudgesLoading)) return;
      if (next === "boards" && mode === "cloud") {
        if (server === undefined) return;
        // The widget may have asked the server since: nothing older than this visit goes over it.
        if (server && lastAnswerAt < front.current) return;
      }

      try {
        const now = new Date();
        const boards = next === "empty" ? [] : devices;
        const sample = mode === "demo";
        const shown = JSON.stringify(boards.map((device) => widgetBoard(device, now, sample ? null : now, { friends }))) + (next === "boards" && server ? server.key : "");
        if (shown === last.current.boards && !force && now.getTime() - last.current.at < SAME_AGAIN_MS) return;

        const moments = widgetTimeline(boards, {
          friends,
          link: Linking.createURL("/"),
          now,
          sample,
          // Whose boards these are, the key must be, too.
          ...(next === "boards" && !sample && server ? { server: { at: now.getTime(), key: server.key, url: server.url } } : {}),
        });
        const labels = boardLabels(boards);
        const habits = JSON.stringify(boards.map(({ id }) => [id, labels[id]]));
        for (const { style, widget } of addOneWidgets) {
          if (habits !== last.current.habits) {
            widget.setConfigurationParameterEnum("habit", boards.length > 0 ? [AUTOMATIC, ...boards.map(({ id }) => ({ name: labels[id], value: id }))] : undefined);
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
    [cheersLoading, devices, friends, hasLoaded, lastAnswerAt, mode, nudgesLoading, owner, server, status],
  );

  useEffect(() => publish(false), [publish]);

  // With a key of its own the widget can ask the server while the app is closed.
  useEffect(() => {
    if (mode !== "cloud" || status !== "signedIn" || !owner) return;
    let isCurrent = true;
    const keep = (answer: WidgetServer | null) => {
      if (isCurrent) setKnown({ owner, server: answer });
    };
    keptWidgetServer(owner)
      .catch(() => null)
      .then((kept) => {
        keep(kept);
        return widgetServer(owner);
      })
      .then(keep)
      .catch((error) => failures.note(error, "widget"));
    return () => {
      isCurrent = false;
    };
  }, [mode, owner, status]);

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
      if (state === "background") {
        publish(true);
        away.current = true;
      } else if (state === "active" && away.current) {
        away.current = false;
        front.current = Date.now();
      }
    });
    return () => subscription.remove();
  }, [publish]);

  return null;
}
