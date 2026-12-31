import type { ComponentProps } from "react";

import { CheerButton } from "@/components/cheers/cheer-button";
import { FadeInPlace } from "@/components/ui/fade-in-place";
import { Swap } from "@/components/ui/swap";
import { useCheers } from "@/hooks/use-cheers";
import { useAreFriendsOld } from "@/hooks/use-friends-boards";
import { useNudges } from "@/hooks/use-nudges";
import { openNudge, showsNudge } from "@/lib/nudges";

import { NudgeButton } from "./nudge-button";

/** One place for what a friend can get today: a cheer once they checked in today, else a nudge, also after a check-in was taken back. */
export function FriendButton(props: ComponentProps<typeof CheerButton>) {
  const { cheers } = useCheers();
  const { nudges } = useNudges();
  const isOld = useAreFriendsOld();
  const nudge = !props.ready && showsNudge(nudges, props.boardId);
  // On Home the friends of the last time are there before anybody knows what they can get today.
  return <FadeInPlace>{!isOld && (nudge || cheers.available) ? <Swap end id={nudge ? "nudge" : "cheer"}>{nudge ? <NudgeButton boardId={props.boardId} habit={props.habit} icon={props.icon} key={props.boardId} name={props.name} to={openNudge(nudges, props.boardId) ?? null} /> : <CheerButton {...props} />}</Swap> : null}</FadeInPlace>;
}
