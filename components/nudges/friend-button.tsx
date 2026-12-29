import type { ComponentProps } from "react";

import { CheerButton } from "@/components/cheers/cheer-button";
import { Swap } from "@/components/ui/swap";
import { useCheers } from "@/hooks/use-cheers";
import { useNudges } from "@/hooks/use-nudges";
import { openNudge, showsNudge } from "@/lib/nudges";

import { NudgeButton } from "./nudge-button";

/** One place for what a friend can get today: a cheer once they checked in or completed their week, else a nudge, also after a check-in was taken back. */
export function FriendButton(props: ComponentProps<typeof CheerButton>) {
  const { cheers } = useCheers();
  const { nudges } = useNudges();
  const nudge = !props.ready && showsNudge(nudges, props.boardId);
  if (!nudge && !cheers.available) return null;
  return <Swap end id={nudge ? "nudge" : "cheer"}>{nudge ? <NudgeButton boardId={props.boardId} habit={props.habit} icon={props.icon} key={props.boardId} name={props.name} to={openNudge(nudges, props.boardId) ?? null} /> : <CheerButton {...props} />}</Swap>;
}
