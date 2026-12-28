import { Pressable, Text } from "react-native";

import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { showToast } from "@/lib/dialog";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { withAlpha } from "@/lib/color";
import { failures } from "@/lib/observability";

import { CheerSymbol } from "./cheer-symbol";

/** One tap, once: a cheer can't be taken back, and it needs no question. `icon`: only the symbol, where there is no room for words. */
export function CheerButton({ cheered, day, icon, label = "Cheer", name, onCheered, userId }: { cheered: boolean; /** The day it is about. */ day?: string; icon?: boolean; label?: string; name: string; /** Told at the tap, and again if nothing went out. */ onCheered?: (cheered: boolean) => void; userId: string }) {
  const { cheer } = useCheers();

  async function send() {
    triggerPrimaryActionSuccessHaptic();
    onCheered?.(true);
    try {
      if ((await cheer({ day, userIds: [userId] })) === 0) {
        onCheered?.(false);
        showToast(`You already cheered ${name}, or that day is over`);
      }
      // Beside a word, "Cheered" says it already.
      else if (icon) showToast(`You cheered ${name}`);
    } catch (error) {
      onCheered?.(false);
      failures.note(error, "cheers");
      triggerPrimaryActionFailureHaptic();
      showToast("The cheer could not be sent. Check your connection.", "error");
    }
  }

  return (
    <Pressable
      accessibilityLabel={cheered ? `You cheered ${name}` : `${label}, ${name}`}
      accessibilityRole="button"
      accessibilityState={{ disabled: cheered }}
      disabled={cheered}
      hitSlop={4}
      onPress={() => void send()}
      style={({ pressed }) => ({
        height: 40,
        minWidth: 40,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        paddingLeft: icon ? 0 : 12,
        paddingRight: icon ? 0 : 15,
        borderRadius: 20,
        borderCurve: "continuous",
        backgroundColor: cheered ? "transparent" : withAlpha(theme.colors.textPrimary, 0.1),
        borderWidth: 1,
        borderColor: cheered ? withAlpha(theme.colors.textPrimary, 0.1) : "transparent",
        transform: [{ scale: pressed ? 0.95 : 1 }],
      })}
    >
      <CheerSymbol on={cheered} size={icon ? 20 : 18} />
      {icon ? null : (
        <Text style={{ color: cheered ? theme.colors.textSecondary : theme.colors.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.25 }}>{cheered ? "Cheered" : label}</Text>
      )}
    </Pressable>
  );
}
