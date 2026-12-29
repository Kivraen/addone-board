import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQueryClient } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { type Href, usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { useAuth } from "@/hooks/use-auth";
import { useCheers } from "@/hooks/use-cheers";
import { useDevices } from "@/hooks/use-devices";
import { useNotificationChoices } from "@/hooks/use-notifications";
import { useFollowing } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { hasOwnDays } from "@/lib/app-habit";
import { personRoute } from "@/lib/community/links";
import { byCheckIn } from "@/lib/community/today";
import { askFirst, showDialog, showToast } from "@/lib/dialog";
import { triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { readTap, shouldAsk, showsWhileOpen } from "@/lib/notification-rules";
import { askNotificationPermission, notificationPermission, registerThisPhone } from "@/lib/notifications";
import { failures } from "@/lib/observability";

const ASKED_KEY = "addone.notifications.asked";
const AFTER_START_MS = 2_000;
const AFTER_CELEBRATION_MS = 6_000;

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const shows = showsWhileOpen(notification.request.content.data);
    return { shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: shows, shouldShowList: shows };
  },
});

/** People stays open at most this long until the person's boards are known. */
const PERSON_WITHIN_MS = 6_000;

/** "Mia checked in today": from People on to Mia's boards, the one with the check-in in front. Back leads to People. */
function OpenPerson({ onDone, userId }: { onDone: () => void; userId: string }) {
  const router = useRouter();
  const path = usePathname();
  const { hasCommunity, refreshCommunityBoards, sharedBoards } = useFriends({ live: false });
  const { entries } = useFollowing(hasCommunity);
  const [isRead, setIsRead] = useState(false);
  const [isLate, setIsLate] = useState(false);
  const wasOnPeople = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsLate(true), PERSON_WITHIN_MS);
    return () => clearTimeout(timer);
  }, []);
  // What the app kept can be older than the check-in, or know only an earlier one on another board.
  useEffect(() => {
    if (!hasCommunity) return;
    let stopped = false;
    void Promise.resolve(refreshCommunityBoards()).finally(() => {
      // One step later: the query tells the page of its new boards only after it has answered here.
      setTimeout(() => (stopped ? undefined : setIsRead(true)), 0);
    });
    return () => {
      stopped = true;
    };
  }, [hasCommunity, refreshCommunityBoards]);

  const latest = byCheckIn(sharedBoards.filter((board) => board.ownerUserId === userId)).at(0);
  const handle = latest?.ownerHandle ?? entries.find((entry) => entry.ownerUserId === userId)?.handle ?? null;
  const isKnown = isRead || isLate;
  const boardId = latest?.boardId;
  useEffect(() => {
    if (path !== "/friends") {
      // They went somewhere else meanwhile.
      if (wasOnPeople.current || isLate) onDone();
      return;
    }
    wasOnPeople.current = true;
    if (handle && isKnown) router.push(personRoute(handle, boardId) as Href);
    else if (!isLate) return;
    onDone();
  }, [boardId, handle, isKnown, isLate, onDone, path, router]);
  return null;
}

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

  // A nudge told while AddOne is open, or tapped: Home shows it now, not at its next look.
  const queryClient = useQueryClient();
  const userId = user?.id;
  const readNudges = useCallback((notification: Notifications.Notification) => {
    if (notification.request.content.data?.kind === "nudge") void queryClient.invalidateQueries({ queryKey: addOneQueryKeys.nudges(userId) });
  }, [queryClient, userId]);
  useEffect(() => {
    if (!ready) return;
    const listening = Notifications.addNotificationReceivedListener(readNudges);
    return () => listening.remove();
  }, [readNudges, ready]);

  const response = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);
  const [person, setPerson] = useState<{ id: string; tap: string } | null>(null);
  const personOpened = useCallback(() => setPerson(null), []);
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
    readNudges(response.notification);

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
      router.navigate("/community/people" as Href);
      return;
    }
    router.navigate("/friends");
    setPerson(tap.person ? { id: tap.person, tap: id } : null);
    if (tap.now || tap.ask) setTapped({ ...tap, title: response.notification.request.content.title });
  }, [legalAcceptanceStatus, readNudges, ready, response, router, status]);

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
        const sent = (await sendCheer({ days: tapped.days, userIds: tapped.cheer })) ?? 0;
        if (sent > 0) triggerPrimaryActionSuccessHaptic();
        showToast(sent > 1 ? `${sent} cheers sent` : sent === 1 ? "Cheer sent" : "This can’t be cheered right now");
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

  return person ? <OpenPerson key={person.tap} onDone={personOpened} userId={person.id} /> : null;
}
