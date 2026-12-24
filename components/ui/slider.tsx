import NativeSlider from "@react-native-community/slider";

export interface SliderProps {
  disabled?: boolean;
  label: string;
  max: number;
  maximumTrackTintColor: string;
  min: number;
  minimumTrackTintColor: string;
  onChange: (value: number) => void;
  thumbTintColor: string;
  value: number;
}

/** Whole numbers from `min` to `max`. */
export function Slider({ label, max, min, onChange, ...props }: SliderProps) {
  const change = (value: number) => onChange(Math.round(value));
  return <NativeSlider {...props} accessibilityLabel={label} maximumValue={max} minimumValue={min} onSlidingComplete={change} onValueChange={change} step={1} />;
}
