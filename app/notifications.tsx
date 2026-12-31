import { Redirect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, View } from "react-native";

import { BootScreen } from "@/components/app/boot-screen";
import { Body, CommunityScreen, Headline, Notice } from "@/components/community/community-ui";
import { SettingsGroup, SettingsSwitchRow } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { Icon } from "@/components/ui/icon";
import { Said } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCheers } from "@/hooks/use-cheers";
import { type NotificationChoices, useNotificationChoices } from "@/hooks/use-notifications";
import { useNudges } from "@/hooks/use-nudges";
import { plainProblem } from "@/lib/device-command-messages";
import { askNotificationPermission, hasNotifications, notificationPermission, type Permission, registerThisPhone } from "@/lib/notifications";
import { failures } from "@/lib/observability";
import { hush, NOT_SAVED, sayProblem } from "@/lib/said";

/** iOS has answered late, right after the phone started: the page doesn't wait for it any longer than this. */
const ANSWER_WITHIN_MS = 3_000;

export default function NotificationsRoute() {
  const { mode, status } = useAuth();
  const { choices, error, isLoading, save } = useNotificationChoices();
  const { cheers } = useCheers();
  const { nudges } = useNudges();
  const [permission, setPermission] = useState<Permission | null>(null);
  const [isLate, setIsLate] = useState(false);
  const [asking, setAsking] = useState(false);

  const look = useCallback(() => {
    notificationPermission().then(setPermission).catch((problem) => failures.note(problem, "notifications"));
  }, []);
  useEffect(() => {
    look();
    // Back from the phone's settings.
    const watching = AppState.addEventListener("change", (state) => (state === "active" ? look() : undefined));
    const timer = setTimeout(() => setIsLate(true), ANSWER_WITHIN_MS);
    return () => {
      clearTimeout(timer);
      watching.remove();
    };
  }, [look]);

  if (!hasNotifications || mode === "demo") return <Redirect href="/profile" />;
  if (status === "loading") return <BootScreen />;
  if (status !== "signedIn") return <Redirect href="/sign-in" />;
  // Opened by a direct link while the server sends none.
  if (choices?.available === false) return <Redirect href="/profile" />;

  async function turnOn() {
    setAsking(true);
    try {
      const answer = await askNotificationPermission();
      setPermission(answer);
      if (answer === "allowed") await registerThisPhone();
    } catch (problem) {
      failures.note(problem, "notifications");
      sayProblem("notifications", "Notifications could not be turned on. Try again.");
    } finally {
      setAsking(false);
    }
  }

  function change(patch: Partial<NotificationChoices>) {
    if (!choices) return;
    const place = `notify ${Object.keys(patch)[0]}`;
    hush(place);
    const { checkins, cheer, followers, nudge, people, restart, week } = { ...choices, ...patch };
    save({ checkins, cheer, followers, nudge, people, restart, week }).catch(() => sayProblem(place, NOT_SAVED));
  }

  // Until iOS answers, nothing is said about it, and the choices can be made: they are kept in the account.
  const allowed = permission === "allowed" || permission === null;
  return (
    <CommunityScreen fallbackHref="/settings" loading={(isLoading || (permission === null && !isLate)) && "Loading notifications"} title="Notifications">
      {error || !choices ? (
        <Notice text={plainProblem(error, "This page could not be loaded. Open it again.")} tone="error" />
      ) : (
        <>
          {allowed ? null : (
            <GlassCard style={{ gap: 18, padding: 20 }}>
              <View style={{ alignItems: "center", gap: 8 }}>
                <Icon color={theme.colors.textPrimary} name="bell" size={30} />
                <Headline>Notifications are off</Headline>
                <Body center>
                  {permission === "refused" ? "This iPhone doesn’t let AddOne send any. You can change that in its settings." : "Allow them to hear about your week and the people you follow."}
                </Body>
              </View>
              {permission === "refused" ? (
                <Button label="Open iPhone settings" onPress={() => void Linking.openSettings()} />
              ) : (
                <Button label="Allow notifications" loading={asking} onPress={() => void turnOn()} />
              )}
            </GlassCard>
          )}
          {/* Not in the card: that is gone once iOS allows them, and this phone can still fail to register. */}
          <Said center gap={32} of="notifications" />
          <SettingsGroup footer={`At most two a week, plus new followers${cheers.available ? " and one a day when somebody cheers you" : ""}${nudges.available ? ". Nudges come when a friend sends one" : ""}.`}>
            <SettingsSwitchRow
              detail="Sunday evening, when one press still completes it."
              disabled={!allowed}
              onChange={(week) => change({ week })}
              said="notify week"
              title="Your week"
              value={choices.week}
            />
            <SettingsSwitchRow
              detail="Sunday morning, when they completed the week."
              disabled={!allowed}
              onChange={(people) => change({ people })}
              said="notify people"
              title="People you follow"
              value={choices.people}
            />
            <SettingsSwitchRow
              detail="When somebody starts to follow you, at most once an hour."
              disabled={!allowed}
              onChange={(followers) => change({ followers })}
              said="notify followers"
              title="New followers"
              value={choices.followers}
            />
            {cheers.available ? (
              <SettingsSwitchRow
                detail="When somebody cheers you, once a day."
                disabled={!allowed}
                onChange={(cheer) => change({ cheer })}
                said="notify cheer"
                title="Cheers"
                value={choices.cheer}
              />
            ) : null}
            {nudges.available ? (
              <SettingsSwitchRow
                detail="When a friend nudges you, and when somebody you nudged checks in."
                disabled={!allowed}
                onChange={(nudge) => change({ nudge })}
                said="notify nudge"
                title="Nudges"
                value={choices.nudge}
              />
            ) : null}
            <SettingsSwitchRow
              detail="One Monday morning, after two weeks without a day."
              disabled={!allowed}
              onChange={(restart) => change({ restart })}
              said="notify restart"
              title="A fresh start"
              value={choices.restart}
            />
          </SettingsGroup>
          <SettingsGroup footer="During the day, with everyone in one message. At most one an hour." title="More, if you like">
            <SettingsSwitchRow
              detail="Each day that people you follow check in."
              disabled={!allowed}
              onChange={(checkins) => change({ checkins })}
              said="notify checkins"
              title="Check-ins"
              value={choices.checkins}
            />
          </SettingsGroup>
        </>
      )}
    </CommunityScreen>
  );
}
