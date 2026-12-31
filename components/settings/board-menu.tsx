import type { ComponentRef, RefObject } from "react";
import type { View } from "react-native";

import { FloatingMenu } from "@/components/ui/floating-menu";
import { boardLabels } from "@/lib/owned-boards";
import type { AddOneDevice } from "@/types/addone";

/** Floats under the switch in Settings: whose settings to show, each name in full. */
export function BoardMenu({ boards, ...props }: {
  anchor: RefObject<ComponentRef<typeof View> | null>;
  boards: AddOneDevice[];
  currentId: string;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  const labels = boardLabels(boards);
  return <FloatingMenu {...props} choices={boards.map(({ id, name }) => ({ id, label: labels[id] ?? name }))} />;
}
