import { useState } from "react";

import { useRoutedDevice } from "@/components/devices/device-route-context";
import { PaletteColorEditor } from "@/components/settings/palette-color-editor";
import { DeviceSettingsScaffold } from "@/components/settings/device-settings-scaffold";
import { EditablePaletteRole, getPaletteLabel } from "@/lib/device-settings";
import { paletteById } from "@/constants/palettes";
import { EMPTY_DEVICE_PALETTE_LABELS, usePaletteLabelStore } from "@/store/palette-label-store";

export default function DeviceSettingsColorsRoute() {
  const device = useRoutedDevice();
  const [activeRole, setActiveRole] = useState<EditablePaletteRole>("on");
  const paletteLabels = usePaletteLabelStore((state) => state.labelsByDeviceId[device.id] ?? EMPTY_DEVICE_PALETTE_LABELS);
  const setPaletteLabel = usePaletteLabelStore((state) => state.setPaletteLabel);

  return (
    <DeviceSettingsScaffold device={device} title="Edit palette">
      {(settings) => (
        (() => {
          const paletteBaseLabel = paletteById[settings.draft.paletteId]?.name ?? "Classic";
          const paletteLabel = getPaletteLabel(settings.draft.paletteId, paletteLabels[settings.draft.paletteId] ?? paletteBaseLabel);

          return (
            <PaletteColorEditor
              activeRole={activeRole}
              appliedDraft={settings.baseDraft}
              draft={settings.draft}
              device={settings.device}
              onChangePaletteLabel={(label, fallbackLabel) => setPaletteLabel(device.id, settings.draft.paletteId, label, fallbackLabel)}
              onChangeRoleColor={settings.setColorRole}
              onResetPalette={settings.resetPalette}
              onSelectRole={setActiveRole}
              paletteBaseLabel={paletteBaseLabel}
              paletteLabel={paletteLabel}
            />
          );
        })()
      )}
    </DeviceSettingsScaffold>
  );
}
