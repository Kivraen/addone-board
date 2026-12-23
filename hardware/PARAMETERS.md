# All parameters

Every parameter in [the Fusion file](cad/addone-fusion.f3d), with its saved value. [Change the model](CHANGE-THE-MODEL.md) explains the common changes. Set **DrillLater** to 1 for B or 0 for A. Use **Modify → Change Parameters**. A dash indicates a unitless value.

## Favorites

| Parameter | Expression | Unit | Purpose |
|---|---|---|---|
| **ButtonFront** | `31.5 mm` | mm | Center from front rim. Keep nut clear of clip slots and the rear panel. |
| **ButtonHoleDia** | `SwitchBarrel + 0.4 mm` | mm | Opening A. Adds 0.40 mm on diameter for printing. Check the barrel fit and flange overlap before assembly. |
| **ButtonPocketDia** | `25 mm` | mm | Inside diameter for B. The original pocket is 25 mm. Use ButtonHoleDia for the through cut in A. |
| **ButtonRight** | `39.5 mm` | mm | Center from the right end viewed from the front. Check the corners and internal boards. |
| **ButtonSkin** | `2.4 mm` | mm | Outer skin left over the inside pocket in B. Keep above ButtonMarkDepth and below SwitchWall. |
| **CaseDepth** | `63 mm` | mm | Total depth. Recheck BoltLength and harness room when changing depth. |
| **ClipFit** | `0.20 mm` | mm | Neck clearance on each side of the slide clip. Test changes in 0.05 mm steps. |
| **Columns** | `21` | – | Whole number. 21 matches the cut LED panel. Check electronics before making the case smaller. |
| **DrillLater** | `1` | – | 1 = original inside pocket with drill mark. 0 = full through hole. Hide groups 04 to 06 for option B. |
| **FitGap** | `0.2 mm` | mm | Nominal per-side clearance at lens, diffuser flange and case slots. |
| **FootThickness** | `3 mm` | mm | Total rubber foot height including base. 1 mm sits in the enclosure. |
| **FootWidth** | `12.7 mm` | mm | Outside width of the adhesive base. Keep below FootSize. |
| **NutEnvelope** | `30 mm` | mm | Assumed width across switch nut corners. Verify against actual hardware. |
| **PilotDia** | `1.8 mm` | mm | Carrier post pilot for board screws. Test with your screw and filament. |
| **PixelPitch** | `10 mm` | mm | LED center spacing. The tested panel uses 10 mm. |
| **PixelSize** | `7 mm` | mm | Light window width. Leave room between windows for TraceSlot and the end shield. |
| **PortBottom** | `22.5 mm` | mm | Rear opening centre above base |
| **PortDia** | `12 mm` | mm | Rear through bore. Use 12 mm for the tested jack. Keep below JackFlange. |
| **PortLeft** | `58.6 mm` | mm | Rear opening centre from left edge, as seen from front |
| **PortRecessDepth** | `2.4 mm` | mm | Depth from the outside. BackWall minus this depth gives the clamping thickness. |
| **PortRecessDia** | `14 mm` | mm | Rear shoulder diameter. Allow room for the actual jack flange. |
| **Rows** | `8` | – | Whole number. Use 8 for this 80 mm panel. |
| **ScrewBore** | `4.4 mm` | mm | Case clearance for rear screws. Check HeadBore and NutBore separately. |

## Other controls and calculated dimensions

| Parameter | Expression | Unit | Purpose |
|---|---|---|---|
| **AuxBase** | `AuxTop - AuxPitch` | mm | Calculated from AuxTop - AuxPitch. Edit the source dimensions. |
| **AuxPitch** | `27.2 mm` | mm | Right board hole spacing |
| **AuxTop** | `17.2487 mm` | mm | Right board upper Z from centre |
| **AuxX** | `34.2356 mm` | mm | Right board hole X from centre |
| **BackWall** | `7 mm` | mm | Material behind electronics |
| **BoardLeft** | `-69 mm` | mm | Left board hole column from centre |
| **BoardRight** | `BoardLeft + BoardSpan` | mm | Calculated from BoardLeft + BoardSpan. Edit the source dimensions. |
| **BoardRise** | `46.5 mm` | mm | Left board hole pitch vertically |
| **BoardSpan** | `54 mm` | mm | Left board hole pitch across |
| **BoardTop** | `BoardRise / 2` | mm | Calculated from BoardRise / 2. Edit the source dimensions. |
| **BoltLength** | `50 mm` | mm | Illustrative length below the head. Check real screws against the stack. |
| **BorderX** | `13.5 mm` | mm | Side margin beyond a half pitch |
| **BorderZ** | `5.5 mm` | mm | Top and bottom margin beyond a half pitch |
| **BossHeight** | `5.5 mm` | mm | Screw boss projection from plate |
| **BossWidth** | `7 mm` | mm | Nut housing width |
| **ButtonMarkDepth** | `0.5 mm` | mm | Depth of the drill mark. Keep below ButtonSkin. |
| **ButtonMarkDia** | `2 mm` | mm | Diameter of the drill locator. Keep larger than twice ButtonMarkDepth. |
| **ButtonNutHeight** | `3 mm` | mm | Illustrative retaining nut thickness |
| **ButtonX** | `CaseW / 2 - ButtonRight` | mm | Calculated from CaseW / 2 - ButtonRight. Edit the source dimensions. |
| **ButtonY** | `FrontY + ButtonFront` | mm | Calculated from FrontY + ButtonFront. Edit the source dimensions. |
| **CarrierDepth** | `4 mm` | mm | Electronics carrier thickness |
| **CarrierH** | `PlateH - 1 mm` | mm | Calculated from PlateH - 1 mm. Edit the source dimensions. |
| **CarrierRim** | `3.5 mm` | mm | Electronics carrier border |
| **CarrierW** | `FaceW - 31 mm` | mm | Calculated from FaceW - 31 mm. Edit the source dimensions. |
| **CaseH** | `FaceH + 2 * RimWidth` | mm | Calculated from FaceH + 2 * RimWidth. Edit the source dimensions. |
| **CaseW** | `FaceW + 2 * RimWidth` | mm | Calculated from FaceW + 2 * RimWidth. Edit the source dimensions. |
| **ClipReach** | `33 mm` | mm | Wire clip rail length from carrier socket shoulder |
| **DetailHeight** | `4 mm` | mm | Height of local component opening in the strip divider |
| **DetailSpan** | `5.4 mm` | mm | Original length of tapered light shield |
| **DetailWidth** | `3 mm` | mm | Width of local component opening in the strip divider |
| **DetailX** | `-GridX + PixelPitch / 2` | mm | Original end component between the first two light apertures |
| **DetailZ** | `GridZ` | mm | End component follows the outside LED row |
| **FaceH** | `Rows * PixelPitch + 2 * BorderZ` | mm | Calculated from Rows * PixelPitch + 2 * BorderZ. Edit the source dimensions. |
| **FaceRadius** | `10 mm` | mm | Acrylic corners. Sets concentric radii through the housing. |
| **FaceStock** | `3 mm` | mm | Acrylic thickness |
| **FaceW** | `Columns * PixelPitch + 2 * BorderX` | mm | Calculated from Columns * PixelPitch + 2 * BorderX. Edit the source dimensions. |
| **FloorY** | `RearY - BackWall` | mm | Calculated from RearY - BackWall. Edit the source dimensions. |
| **FootBase** | `0.45 mm` | mm | Estimated thickness of the adhesive backing lip, within FootThickness. |
| **FootDraft** | `29 deg` | deg | Estimated side angle from vertical for the tapered rubber bumper. |
| **FootSize** | `13.2 mm` | mm | Square recess width in the enclosure. Greater than FootWidth. |
| **FrontY** | `-FaceStock - Reveal` | mm | Calculated from -FaceStock - Reveal. Edit the source dimensions. |
| **GridX** | `( Columns - 1 ) * PixelPitch / 2` | mm | Calculated from ( Columns - 1 ) * PixelPitch / 2. Edit the source dimensions. |
| **GridZ** | `( Rows - 1 ) * PixelPitch / 2` | mm | Calculated from ( Rows - 1 ) * PixelPitch / 2. Edit the source dimensions. |
| **GuidePitch** | `45 mm` | mm | Wire guide spacing |
| **GuideShift** | `-0.2902 mm` | mm | Wire guide datum |
| **HeadBore** | `5.7 mm` | mm | Rear head diameter |
| **HeadDepth** | `3.33 mm` | mm | Rear head depth |
| **HeaderDrop** | `18 mm` | mm | Header below top row |
| **HeaderOffset** | `26 mm` | mm | Left header horizontal pitch |
| **HeaderZ** | `BoardTop - HeaderDrop` | mm | Calculated from BoardTop - HeaderDrop. Edit the source dimensions. |
| **JackBody** | `10.5 mm` | mm | Nominal rear jack barrel diameter. For reference only. |
| **JackFlange** | `13.5 mm` | mm | Outer diameter of the rear jack flange. Keep below PortRecessDia. |
| **JackLength** | `20 mm` | mm | Illustrative rear jack length. Verify real cable clearance. |
| **JackNutFlats** | `13 mm` | mm | Illustrative DC jack nut across flats |
| **JackNutHeight** | `2.5 mm` | mm | Illustrative DC jack nut thickness |
| **LipRound** | `2.5 mm` | mm | Bezel entry easing |
| **LipWeight** | `0.100` | – | Inner edge tangent weight. The original shell uses 0.10. |
| **NutBore** | `3 mm` | mm | Diffuser pilot diameter |
| **NutFlats** | `5.6 mm` | mm | Captured nut across flats |
| **NutHeight** | `2.5 mm` | mm | Nut slot height |
| **PixelFilm** | `0.4 mm` | mm | Thickness of each light insert |
| **PixelRadius** | `1 mm` | mm | Corner radius on windows and inserts |
| **PlateDepth** | `5 mm` | mm | Optical plate to carrier interface |
| **PlateH** | `FaceH - 2 * PlateInset` | mm | Calculated from FaceH - 2 * PlateInset. Edit the source dimensions. |
| **PlateInset** | `4.6 mm` | mm | Inset from lens perimeter to optical plate |
| **PlateR** | `FaceRadius - PlateInset` | mm | Calculated from FaceRadius - PlateInset. Edit the source dimensions. |
| **PlateW** | `FaceW - 2 * PlateInset` | mm | Calculated from FaceW - 2 * PlateInset. Edit the source dimensions. |
| **PortX** | `PortLeft - CaseW / 2` | mm | Calculated from PortLeft - CaseW / 2. Edit the source dimensions. |
| **PortZ** | `PortBottom - CaseH / 2` | mm | Calculated from PortBottom - CaseH / 2. Edit the source dimensions. |
| **PostBlend** | `3.5 mm` | mm | Radius at the seven screw post roots. Keep below PostHeight - CarrierDepth. |
| **PostHeight** | `8 mm` | mm | Height from diffuser to circuit board |
| **PostOD** | `5 mm` | mm | Board support diameter |
| **RailX** | `CarrierW / 2 - CarrierRim` | mm | Calculated from CarrierW / 2 - CarrierRim. Edit the source dimensions. |
| **RailZ** | `CarrierH / 2 - CarrierRim` | mm | Calculated from CarrierH / 2 - CarrierRim. Edit the source dimensions. |
| **RearY** | `FrontY + CaseDepth` | mm | Calculated from FrontY + CaseDepth. Edit the source dimensions. |
| **Register** | `2 mm` | mm | Depth of diffuser flange |
| **ReliefDepth** | `1.5 mm` | mm | Rear strip and light relief |
| **Reveal** | `2.2 mm` | mm | Bezel projection in front of lens |
| **RimWidth** | `6 mm` | mm | Material outside the nominal face |
| **ScrewEnd** | `11.9 mm` | mm | Screw axis from top and bottom of plate |
| **ScrewSide** | `4 mm` | mm | Screw axis from edge of diffuser plate |
| **ScrewX** | `PlateW / 2 - ScrewSide` | mm | Calculated from PlateW / 2 - ScrewSide. Edit the source dimensions. |
| **ScrewZ** | `PlateH / 2 - ScrewEnd` | mm | Calculated from PlateH / 2 - ScrewEnd. Edit the source dimensions. |
| **SinkOD** | `6 mm` | mm | Diffuser countersink mouth |
| **SwitchBarrel** | `22 mm` | mm | Reference thread diameter. ButtonHoleDia includes the print allowance. |
| **SwitchCap** | `18 mm` | mm | Reference only. Moving face diameter |
| **SwitchDepth** | `25 mm` | mm | Under-flange envelope including terminals. Does not specify usable thread length. |
| **SwitchHead** | `25 mm` | mm | Reference only. Outer flange diameter |
| **SwitchWall** | `( CaseH - PlateH ) / 2 - FitGap` | mm | Calculated full wall at switch. Requires a switch rated for this panel thickness. Supplied 8 mm panel limit is exceeded at default. |
| **TabHook** | `1 mm` | mm | Inward hook engagement |
| **TabLength** | `10 mm` | mm | Tongue insertion depth |
| **TabSeat** | `3 mm` | mm | Hook starts this far behind the plate |
| **TabShift** | `-0.425 mm` | mm | Asymmetric source tongue datum |
| **TabSpan** | `170 mm` | mm | First to last tongue, centre to centre |
| **TabWidth** | `10 mm` | mm | Width of retention tongues |
| **TabX** | `TabShift - TabSpan / 2` | mm | Calculated from TabShift - TabSpan / 2. Edit the source dimensions. |
| **TabZ** | `PlateH / 2 + 3 mm` | mm | Calculated from PlateH / 2 + 3 mm. Edit the source dimensions. |
| **TraceSlot** | `1.6 mm` | mm | Rear clearance between LED columns. Keep below DetailWidth. |
| **WebWidth** | `3 mm` | mm | Board support web width |
| **WebY** | `PlateDepth + CarrierDepth` | mm | Calculated from PlateDepth + CarrierDepth. Edit the source dimensions. |
| **WingX** | `RailX - 24.5 mm` | mm | Calculated from RailX - 24.5 mm. Edit the source dimensions. |
