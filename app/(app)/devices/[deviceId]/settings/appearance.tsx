import { Ionicons } from "@expo/vector-icons";
import Slider from "@react-native-community/slider";
import { useRouter } from "expo-router";
import { Pressable, Switch, Text, View } from "react-native";

import { useRoutedDevice } from "@/components/devices/device-route-context";
import {
  DeviceSettingsScaffold,
  SettingsFieldLabel,
  SETTINGS_HEADER_GAP,
  SettingsNote,
  SETTINGS_PAGE_GAP,
  SettingsSurface,
  SettingsSwatchStrip,
} from "@/components/settings/device-settings-scaffold";
import { boardPalettes } from "@/constants/palettes";
import { theme } from "@/constants/theme";
import { getMergedPalette } from "@/lib/board";
import { getPaletteLabel } from "@/lib/device-settings";
import { withAlpha } from "@/lib/color";
import { deviceSettingsSectionPath } from "@/lib/device-routes";
import { EMPTY_DEVICE_PALETTE_LABELS, usePaletteLabelStore } from "@/store/palette-label-store";

const APPEARANCE_OPTION_GAP = 12;
// The browser switch has its own colour for the knob when it is on (teal unless set).
const webSwitchProps = process.env.EXPO_OS === "web" ? { activeThumbColor: theme.colors.textPrimary } : null;

function PaletteOption({
  active,
  colors,
  label,
  onEditPress,
  onPress,
}: {
  active: boolean;
  colors: string[];
  label: string;
  onEditPress: () => void;
  onPress: () => void;
}) {
  return (
    <View style={{flexDirection:"row",alignItems:"center",borderRadius:16,backgroundColor:active?"#A5F6CE10":theme.colors.bgSurface,borderWidth:1,borderColor:active?"#A5F6CE66":theme.colors.borderSoft,paddingRight:6}}>
      <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{checked:active}} onPress={onPress}
        style={({pressed})=>({flex:1,flexDirection:"row",alignItems:"center",paddingHorizontal:12,paddingVertical:12,minHeight:62,gap:9,opacity:pressed?.6:1})}>
        <Ionicons color={active?theme.colors.accentSuccess:theme.colors.textMuted} name={active?"checkmark-circle":"ellipse-outline"} size={19}/>
        <Text style={{flex:1,color:theme.colors.textPrimary,fontSize:16,fontWeight:"500"}}>{label}</Text>
        <SettingsSwatchStrip colors={colors}/>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={"Edit "+label+" palette"} onPress={onEditPress}
        style={({pressed})=>({height:44,width:44,alignItems:"center",justifyContent:"center",borderRadius:13,backgroundColor:pressed?theme.colors.bgStrong:theme.colors.bgElevated})}>
        <Ionicons color={theme.colors.textPrimary} name="pencil-outline" size={19}/>
    </Pressable>
  </View>
  );
}

export default function DeviceSettingsAppearanceRoute() {
  const device = useRoutedDevice();
  const router = useRouter();
  const paletteLabels = usePaletteLabelStore((state) => state.labelsByDeviceId[device.id] ?? EMPTY_DEVICE_PALETTE_LABELS);

  return (
    <DeviceSettingsScaffold device={device} title="Appearance">
      {(settings) => {
        const handleEditPalette = (paletteId: string) => {
          if (settings.draft.paletteId !== paletteId) {
            settings.setPalettePreset(paletteId);
          }
          router.push(deviceSettingsSectionPath(device.id, "colors"));
        };

        return (
          <View style={{ gap: SETTINGS_PAGE_GAP }}>
            <SettingsSurface>
              <View style={{ gap: SETTINGS_HEADER_GAP }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <SettingsFieldLabel>Auto brightness</SettingsFieldLabel>
                  <Switch
                    accessibilityLabel="Auto brightness"
                    disabled={settings.isSavingSettings}
                    ios_backgroundColor={withAlpha(theme.colors.textPrimary, 0.18)}
                    onValueChange={(value) => settings.setDraftPatch({ autoBrightness: value })}
                    thumbColor={theme.colors.textPrimary}
                    {...webSwitchProps}
                    trackColor={{
                      false: withAlpha(theme.colors.textPrimary, 0.18),
                      true: theme.colors.accentSuccess,
                    }}
                    value={settings.draft.autoBrightness}
                  />
                </View>
                <SettingsNote>Let the board adjust brightness.</SettingsNote>
              </View>
            </SettingsSurface>

            {!settings.draft.autoBrightness ? (
              <SettingsSurface>
                <View style={{ gap: SETTINGS_HEADER_GAP }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <SettingsFieldLabel>Manual brightness</SettingsFieldLabel>
                    <Text
                      style={{
                        color: theme.colors.textSecondary,
                        fontFamily: theme.typography.label.fontFamily,
                        fontSize: 12,
                        lineHeight: 16,
                      }}
                    >
                      {settings.draft.brightness}%
                    </Text>
                  </View>
                  <SettingsNote>Set brightness directly when auto is off.</SettingsNote>
                </View>

                <Slider
                  disabled={settings.isSavingSettings}
                  maximumTrackTintColor={withAlpha(theme.colors.textPrimary, 0.08)}
                  maximumValue={100}
                  minimumTrackTintColor={theme.colors.textPrimary}
                  minimumValue={0}
                  onSlidingComplete={(value) => settings.setDraftPatch({ brightness: Math.round(value) })}
                  onValueChange={(value) => settings.setDraftPatch({ brightness: Math.round(value) })}
                  step={1}
                  thumbTintColor={theme.colors.textPrimary}
                  value={settings.draft.brightness}
                />
                {settings.validation.brightness ? <SettingsNote tone="error">{settings.validation.brightness}</SettingsNote> : null}
              </SettingsSurface>
            ) : null}

            <SettingsSurface>
              <View style={{ gap: SETTINGS_HEADER_GAP }}>
                <SettingsFieldLabel>Palette</SettingsFieldLabel>
                <SettingsNote>Choose a palette, then edit it if needed.</SettingsNote>
              </View>

              <View style={{ gap: APPEARANCE_OPTION_GAP }}>
                {boardPalettes.map((palette) => {
                  const isActive = settings.draft.paletteId === palette.id;
                  const preview = getMergedPalette(palette.id, isActive ? settings.draft.customPalette : {});
                  return (
                    <PaletteOption
                      key={palette.id}
                      active={isActive}
                      colors={[preview.dayOn, preview.weekSuccess, preview.weekFail]}
                      label={getPaletteLabel(palette.id, paletteLabels[palette.id] ?? palette.name)}
                      onEditPress={() => handleEditPalette(palette.id)}
                      onPress={() => settings.setPalettePreset(palette.id)}
                    />
                  );
                })}
              </View>
            </SettingsSurface>
          </View>
        );
      }}
    </DeviceSettingsScaffold>
  );
}
