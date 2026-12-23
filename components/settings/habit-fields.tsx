import { useState } from "react";
import { View } from "react-native";

import { TextField } from "@/components/ui/text-field";
import { HABIT_NAME_MAX_LENGTH, MINIMUM_GOAL_MAX_LENGTH } from "@/lib/habit-details";

interface HabitText {
  minimum: string;
  name: string;
}

/** The habit's name and its smallest version, with an error only after the field was left. */
export function HabitFields({
  disabled,
  errors,
  namePlaceholder,
  onChange,
  showErrorsAtOnce = false,
  value,
}: {
  disabled?: boolean;
  errors: { minimum?: string | null; name?: string | null };
  namePlaceholder: string;
  onChange: (patch: Partial<HabitText>) => void;
  showErrorsAtOnce?: boolean;
  value: HabitText;
}) {
  const [left, setLeft] = useState({ minimum: showErrorsAtOnce, name: showErrorsAtOnce });
  return (
    <View style={{ gap: 22 }}>
      <TextField
        autoCapitalize="words"
        editable={!disabled}
        error={left.name ? errors.name : null}
        label="Habit"
        maxLength={HABIT_NAME_MAX_LENGTH}
        multiline
        onBlur={() => setLeft((current) => ({ ...current, name: true }))}
        onChangeText={(name) => onChange({ name })}
        placeholder={namePlaceholder}
        returnKeyType="done"
        scrollEnabled={false}
        showCount
        submitBehavior="blurAndSubmit"
        value={value.name}
      />
      <TextField
        autoCapitalize="sentences"
        editable={!disabled}
        error={left.minimum ? errors.minimum : null}
        helper="The smallest version that still counts."
        label="Daily minimum"
        maxLength={MINIMUM_GOAL_MAX_LENGTH}
        multiline
        onBlur={() => setLeft((current) => ({ ...current, minimum: true }))}
        onChangeText={(minimum) => onChange({ minimum })}
        placeholder="15 minutes of exercise"
        returnKeyType="done"
        scrollEnabled={false}
        showCount
        submitBehavior="blurAndSubmit"
        value={value.minimum}
      />
    </View>
  );
}
