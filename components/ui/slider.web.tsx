import NativeSlider from "@react-native-community/slider";
import type { KeyboardEvent } from "react";
import { View } from "react-native";

import { sliderStep } from "@/lib/web-a11y";
import type { SliderProps } from "./slider";

/** The package's slider can't be reached with the keyboard and doesn't say its value. The frame around it does both. */
export function Slider({ disabled, label, max, min, onChange, value, ...props }: SliderProps) {
  const change = (next: number) => onChange(Math.round(next));
  const keys = {
    onKeyDown: (event: KeyboardEvent) => {
      const next = disabled || event.altKey || event.ctrlKey || event.metaKey ? null : sliderStep(event.key, value, min, max);
      if (next === null) return;
      event.preventDefault();
      if (next !== value) onChange(next);
    },
  };
  return (
    <View
      {...(keys as object)}
      aria-disabled={disabled}
      aria-label={label}
      aria-valuemax={max}
      aria-valuemin={min}
      aria-valuenow={value}
      role="slider"
      style={{ borderRadius: 8 }}
      tabIndex={disabled ? -1 : 0}
    >
      <View aria-hidden>
        <NativeSlider {...props} disabled={disabled} maximumValue={max} minimumValue={min} onSlidingComplete={change} onValueChange={change} step={1} value={value} />
      </View>
    </View>
  );
}
