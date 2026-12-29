import { Children, Fragment, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";

import { FoldList } from "@/components/ui/fold";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { isWideWebLayout } from "@/lib/web-layout";

/** Space between two boards in a list. */
export const BOARD_GAP = 18;
const COLUMN_GAP = 24;
/** The least width of a board when two or three stand beside each other. */
const TWO_FROM = 280;
const THREE_FROM = 360;

/** Boards one under the other on a phone, beside each other on a computer. */
export function BoardGrid({ children }: { children: ReactNode }) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { width, ...measured } = useMeasuredWidth();
  if (!wide) return <View style={{ gap: BOARD_GAP }}>{children}</View>;
  const items = Children.toArray(children);
  const columns =
    items.length > 2 && width >= THREE_FROM * 3 + COLUMN_GAP * 2 ? 3 : width >= TWO_FROM * 2 + COLUMN_GAP ? 2 : 1;
  const column = Math.floor((width - COLUMN_GAP * (columns - 1)) / columns);
  return (
    <View
      {...measured}
      style={{ flexDirection: "row", flexWrap: "wrap", columnGap: COLUMN_GAP, rowGap: COLUMN_GAP, opacity: width > 0 ? 1 : 0 }}
    >
      {items.map((item, index) => (
        <View key={index} style={{ width: width > 0 ? column : "100%" }}>
          {item}
        </View>
      ))}
    </View>
  );
}

/** One card for each person: whoever goes folds away, and the next ones come up. */
export function PeopleCards<Person extends { key: string }>({ people, render }: { people: Person[]; render: (person: Person) => ReactNode }) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  if (!wide) return <FoldList gap={BOARD_GAP} items={people} keyOf={(person) => person.key} render={render} />;
  return (
    <BoardGrid>
      {people.map((person) => (
        <Fragment key={person.key}>{render(person)}</Fragment>
      ))}
    </BoardGrid>
  );
}

/** The lines of a long list: one column on a phone, two on a computer. */
export function LineGrid({ children }: { children: ReactNode }) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { width, ...measured } = useMeasuredWidth();
  if (!wide) return <View>{children}</View>;
  const column = width >= 680 ? Math.floor((width - 40) / 2) : width;
  return (
    <View {...measured} style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 40, opacity: width > 0 ? 1 : 0 }}>
      {Children.map(children, (item) => (
        <View style={{ width: width > 0 ? column : "100%" }}>{item}</View>
      ))}
    </View>
  );
}
