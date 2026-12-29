import type { ReactNode } from "react";

import { usePeopleGate } from "@/hooks/use-community";

import { CommunityScreen, ProblemCard } from "./community-ui";
import { ShowBoardQuestion } from "./show-board-card";

/** For the pages about other people that a link can open: the question of the People tab comes first here too. */
export function PeopleGate({ children, title }: { children: ReactNode; title: string }) {
  const { choice, problem, refetch, state } = usePeopleGate();
  if (state === "open") return children;
  return (
    <CommunityScreen loading={!(state === "ask" && choice) && !(state === "failed" && problem) && "Loading…"} title={title}>
      {state === "ask" && choice ? (
        <ShowBoardQuestion choice={choice} />
      ) : state === "failed" && problem ? (
        <ProblemCard onRetry={() => void refetch()} problem={problem} />
      ) : null}
    </CommunityScreen>
  );
}
