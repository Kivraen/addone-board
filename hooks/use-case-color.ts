import { caseColorOf } from "@/lib/case-color";
import { useCaseColors } from "@/store/case-color";
import type { AddOneDevice } from "@/types/addone";

/** What the case of one of my boards was printed in. */
export function useCaseColor(device: AddOneDevice) {
  return useCaseColors((state) => caseColorOf(device, state.waiting));
}
