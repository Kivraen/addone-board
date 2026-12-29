// Someone with several boards: follow all of them, or only some. The same
// sheet later changes it.

import { type ReactNode, useState } from "react";
import { Text, View } from "react-native";

import { Lights } from "@/components/board/small-boards";
import { Appear } from "@/components/ui/appear";
import { Button } from "@/components/ui/button";
import { DialogHeading } from "@/components/ui/dialog-content";
import { Toggle } from "@/components/ui/toggle";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { firstChoice, type FollowChoice, followStep, switchAll, switchBoard } from "@/lib/community/follow-choice";
import { showSheet } from "@/lib/dialog";
import type { BoardPalette, PixelCellState } from "@/types/addone";

export interface FollowableBoard {
  cells: PixelCellState[][];
  habit: string;
  id: string;
  palette: BoardPalette;
}

interface Question {
  /** "Follow" was pressed on this board: it is switched on already. */
  adds: string | null;
  boards: FollowableBoard[];
  followed: string[];
  /** The board that was in front. */
  front: string | null;
  isFollowing: boolean;
  name: string;
  /** What following shows them of me. */
  notice: { body: string; title: string } | null;
  onlyThese: boolean;
}

function Row({ children, isFirst }: { children: ReactNode; isFirst?: boolean }) {
  return (
    <View style={{ minHeight: 64, flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 8, borderTopWidth: isFirst ? 0 : 1, borderColor: withAlpha(theme.colors.textPrimary, 0.08) }}>
      {children}
    </View>
  );
}

const TITLE = { flex: 1, color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.3 } as const;
const QUIET = { color: theme.colors.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 } as const;

function Choose({ ask, onChoose, onUnfollow }: { ask: Question; onChoose: (choice: FollowChoice | null) => void; onUnfollow: () => void }) {
  const [choice, setChoice] = useState(() => firstChoice(ask, ask.adds));
  const { label, step } = followStep(choice, ask);
  return (
    <View style={{ gap: 18 }}>
      <DialogHeading>{ask.isFollowing ? `Following ${ask.name}` : `Follow ${ask.name}`}</DialogHeading>
      <View>
        <Row isFirst>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[TITLE, { flex: undefined }]}>All boards</Text>
            <Appear duration={180} key={String(choice.all)}>
              <Text style={QUIET}>{choice.all ? "New ones too" : "New ones aren’t added"}</Text>
            </Appear>
          </View>
          <Toggle label="All boards, new ones too" onChange={() => setChoice(switchAll(choice, ask.boards, ask.front))} value={choice.all} />
        </Row>
        {ask.boards.map((board, index) => (
          <Row key={board.id}>
            <Lights cells={board.cells} palette={board.palette} width={72} />
            <Text numberOfLines={2} style={TITLE}>{board.habit}</Text>
            <Toggle label={ask.boards.some(({ habit, id }) => habit === board.habit && id !== board.id) ? `${board.habit}, board ${index + 1} of ${ask.boards.length}` : board.habit} onChange={() => setChoice(switchBoard(choice, board.id, ask.boards))} value={choice.picked.includes(board.id)} />
          </Row>
        ))}
      </View>
      {ask.notice ? <Text style={QUIET}>{`${ask.notice.title}. ${ask.notice.body}`}</Text> : null}
      <View style={{ gap: 10 }}>
        <Button disabled={step === null} label={label} onPress={() => onChoose(step === "save" ? choice : null)} />
        {ask.isFollowing ? <Button label={`Unfollow ${ask.name}`} onPress={onUnfollow} tone="secondary" /> : null}
      </View>
    </View>
  );
}

/** Null: closed without a change. Answers once the sheet is gone, so a question can follow it. */
export function askWhichBoards(ask: Question): Promise<FollowChoice | "unfollow" | null> {
  return new Promise((resolve) => {
    let answer: FollowChoice | "unfollow" | null = null;
    let isAnswered = false;
    // The first answer counts, also when something else is pressed while the sheet leaves.
    const say = (chosen: FollowChoice | "unfollow" | null, close: () => void) => {
      if (isAnswered) return;
      isAnswered = true;
      answer = chosen;
      close();
    };
    showSheet(
      ask.isFollowing ? `Following ${ask.name}` : `Follow ${ask.name}`,
      (close) => (
        <Choose
          ask={ask}
          onChoose={(choice) => say(choice, close)}
          onUnfollow={() => say("unfollow", close)}
        />
      ),
      () => resolve(answer),
    );
  });
}
