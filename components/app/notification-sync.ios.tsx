import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import { type Href, usePathname, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { useAuth } from "@/hooks/use-auth";
import { useCheers } from "@/hooks/use-cheers";
import { useDevices } from "@/hooks/use-devices";
import { useNotificationChoices } from "@/hooks/use-notifications";
import { hasOwnDays } from "@/lib/app-habit";
import { askFirst, showDialog, showToast } from "@/lib/dialog";
import { triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { readTap, shouldAsk } from "@/lib/notification-rules";
import { askNotificationPermission, notificationPermission, registerThisPhone } from "@/lib/notifications";
import { failures } from "@/lib/observability";

const ASKED_KEY = "addone.notifications.asked";
const AFTER_START_MS = 2_000;
const AFTER_CELEBRATION_MS = 6_000;

// AddOne is open: Home and People already show it.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: false, shouldShowList: false }),
});

/** Keeps the server's address of this phone right, opens what was tapped, and asks for permission once. */
export function NotificationSync() {
  const router = useRouter();
  const path = usePathname();
  const { legalAcceptanceStatus, mode, status, user } = useAuth();
  const { devices } = useDevices();
  const { choices } = useNotificationChoices();
  const { cheer: sendCheer, cheers, error: cheersError, isLoading: cheersLoading } = useCheers();
  const cheersOn = cheers.available;
  const ready = mode === "cloud" && status === "signedIn" && Boolean(user);
  const available = ready && choices?.available === true;

  useEffect(() => {
    if (!available) return;
    let registered = false;
    const look = () => {
      if (registered) return;
      notificationPermission()
        .then(async (permission) => {
          if (permission !== "allowed" || registered) return;
          registered = true;
          await registerThisPhone();
        })
        .catch((error) => {
          registered = false;
          failures.note(error, "notifications");
        });
    };
    look();
    // Allowed in the iPhone's settings meanwhile, or no connection the last time.
    const watching = AppState.addEventListener("change", (state) => (state === "active" ? look() : undefined));
    return () => watching.remove();
  }, [available, user?.id]);

  const response = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);
  const [tapped, setTapped] = useState<{ cheer: string[]; days: string[]; now: boolean; title: string | null } | null>(null);
  useEffect(() => {
    // Until the terms are checked, the app shows its start screen and has no pages to open.
    if (!response || status === "loading" || (ready && legalAcceptanceStatus === "checking")) return;
    const id = `${response.notification.request.identifier}:${response.actionIdentifier}`;
    if (handled.current === id) return;
    handled.current = id;
    Notifications.clearLastNotificationResponse();
    // Nobody is signed in: it was for the last person.
    if (!ready) return;

    const tap = readTap(response.notification.request.content.data, response.actionIdentifier, new Date(response.notification.date).toDateString() === new Date().toDateString());
    if (tap.open === "home") {
      router.navigate((tap.deviceId ? `/?board=${encodeURIComponent(tap.deviceId)}` : "/") as Href);
      return;
    }
    if (tap.open === "cheers") {
      router.navigate("/cheers" as Href);
      return;
    }
    if (tap.open === "followers") {
      router.navigate("/community/people?list=followers" as Href);
      return;
    }
    router.navigate("/friends");
    if (tap.now || tap.ask) setTapped({ ...tap, title: response.notification.request.content.title });
  }, [legalAcceptanceStatus, ready, response, router, status]);

  // People is open. The cheer itself waits until the app knows whether cheers are on; without an answer it is tried.
  useEffect(() => {
    if (!tapped || cheersLoading) return;
    setTapped(null);
    if (!cheersOn && !cheersError) {
      if (tapped.now) showToast("Cheers are paused right now.");
      return;
    }
    const cheer = async () => {
      try {
        const sent = await sendCheer({ days: tapped.days, userIds: tapped.cheer });
        if (sent > 0) triggerPrimaryActionSuccessHaptic();
        showToast(sent > 1 ? `${sent} cheers sent` : sent === 1 ? "Cheer sent" : "You already cheered this, or it is over");
      } catch (error) {
        failures.note(error, "cheers");
        showToast("The cheer could not be sent. Check your connection.", "error");
      }
    };
    if (tapped.now) void cheer();
    else {
      void askFirst({
        body: tapped.cheer.length > 1 ? "A cheer plays on their boards for a few seconds." : "A cheer plays on their board for a few seconds.",
        confirm: "Cheer",
        title: tapped.title ?? "They completed the week",
      }).then((yes) => (yes ? cheer() : undefined));
    }
  }, [cheersError, cheersLoading, cheersOn, sendCheer, tapped]);

  const hasDays = devices.some(hasOwnDays);
  // Pressed today, maybe just now: the celebration on the board and on Home comes first.
  const pressedToday = devices.some((device) => device.days[device.today.weekIndex]?.[device.today.dayIndex]);
  const onHome = path === "/";
  useEffect(() => {
    if (!available || !hasDays || !onHome) return;
    let stopped = false;
    const timer = setTimeout(() => {
      void (async () => {
        const [asked, permission] = await Promise.all([AsyncStorage.getItem(ASKED_KEY), notificationPermission()]);
        if (stopped || !shouldAsk({ asked: asked !== null, available, hasDays, permission })) return;
        // Kept once it is answered or swiped away: with the app closed over it, the question comes again.
        const keepAsked = () => {
          AsyncStorage.setItem(ASKED_KEY, "yes").catch((error) => failures.note(error, "notifications"));
        };
        showDialog(
          "Want a little help with your week?",
          "AddOne can tell you when one press still completes your week, and when people you follow complete theirs. At most two a week, plus new followers" + (cheersOn ? " and cheers." : ".") + " You can change this in Settings.",
          [
            { onPress: keepAsked, style: "cancel", text: "Not now" },
            {
              text: "Turn on",
              onPress: () => {
                keepAsked();
                askNotificationPermission()
                  .then((answer) => (answer === "allowed" ? registerThisPhone() : undefined))
                  .catch((error) => failures.note(error, "notifications"));
              },
            },
          ],
        );
      })().catch((error) => failures.note(error, "notifications"));
    }, pressedToday ? AFTER_CELEBRATION_MS : AFTER_START_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [available, cheersOn, hasDays, onHome, pressedToday]);

  return null;
}
