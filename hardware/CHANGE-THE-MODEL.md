# Change the model

The AddOne model is parametric: you change a number, and the parts that depend on it follow. This page is for people, and for the AI tools they work with.

| File | What it is | Use it for |
|---|---|---|
| [cad/addone-fusion.f3d](cad/addone-fusion.f3d) | The original Fusion design, with its history and 124 named parameters | Changing sizes the right way. Fusion is free for personal use |
| [cad/addone.step](cad/addone.step) | The same parts as plain solids, without parameters | FreeCAD, Onshape, CadQuery, or an AI tool that writes scripts |
| [source/build_print_files.py](source/build_print_files.py) | Turns a STEP file into the STL, 3MF and DXF files | Making print files after a change |
| [print/addone-bambu-studio.3mf](print/addone-bambu-studio.3mf) | The print project | Printing. It does **not** follow changes in the model |

**Which one is the master?** The Fusion file. It is the only one with the parameters, and the STEP file was exported from it. The script makes the STL, 3MF and front files from the STEP file, so change one of those two and never the STL. The print project is separate: replace its parts by hand.

**To start from, the STEP file is the safe choice for now.**

> **⚠ Not tested yet.** We edited the Fusion file before publishing, and nobody has opened it in Fusion since. **If it does not open, use [cad/addone.step](cad/addone.step).** It has the same parts, but without the parameters.

### The wire clips are newer than the model

The clips in [print/wire-clip.stl](print/wire-clip.stl) and on plate 4 have a firmer foot than the clip in the Fusion and STEP files. Only the foot differs.

| | In the model | In the print files |
|---|---|---|
| Foot, widest | 6.56 mm | 6.87 mm |
| Neck, 3 mm above the bottom of the foot | 4.26 mm | 4.48 mm at the entry, then 4.88 mm |

The slot in the tray is 4.66 mm wide at the neck, so the printed clip is about 0.1 mm too wide on each side, on purpose. As long as the clip in your model is unchanged, the script writes the firm clip, from `source/wire-clip-firm-fit.stl`. If you change the clip in the model, the script writes yours instead.

All sizes are in millimetres. Only the standard size, 21 x 8 lights, has print files, and [at least two boards have been printed from this project](README.md#what-nobody-has-tested-yet), at least one of them probably before the last corrections.

## Change a number in Fusion

1. Open `addone-fusion.f3d` with **File → Open → Open from my computer**.
2. Go to **Design → Solid → Modify → Change Parameters**. The 23 most useful parameters are under **Favorites**. Each has a comment that says what it does.
3. Change **one** thing. Look at the timeline at the bottom: a red or yellow step means that something no longer fits.
4. Go through [the checks](#check-after-every-change).
5. Export the parts you changed, as [described below](#make-new-print-files).

The model has seven groups: 01 Enclosure, 02 Display, 03 Carrier and clips, 04 Controls and power, 05 Case fasteners, 06 Electronics, 07 Rubber feet. Print only parts from 01 to 03, and not the lens in 02, which is cut from acrylic. The rest shows bought parts.

## Which change needs what

| You want | Change | These must follow | Print this first |
|---|---|---|---|
| A smaller button | **Nothing.** [Drill case B to its size](#another-button) | Nothing | `button-drill` |
| A larger button | `SwitchBarrel`, or `ButtonPocketDia` and `ButtonSkin` | Case only | `button-hole` or `button-drill` |
| Another power socket | `PortDia`, `PortRecessDia`, `PortRecessDepth` | Case only | `power-hole` |
| Looser or tighter clips | `ClipFit` | Clips only. [The printed clip is newer than the model](#the-wire-clips-are-newer-than-the-model) | One clip and `clip-slot-and-post` |
| Other nuts | `NutFlats`, `NutHeight` | Light grid, and the pause in the slicer | `nut-slot` |
| Another ESP32 or clock board | **Nothing, if it fits the [module plate](#another-esp32-or-clock-board).** Otherwise the post sizes | The wiring, and the tray if you move posts | The module plate, or the tray, one hour |
| Other rubber feet | `FootSize`, `FootThickness` | Case only | Nothing small. Measure your feet |
| A deeper case | `CaseDepth` | Case and the length of the four screws | Nothing small. Check a section on the screen |
| Thicker walls | [`RimWidth`](#thicker-walls) | Case only. The outside grows | Nothing small. Check a section on the screen |
| Text or a logo | [Engrave the back](#a-name-or-logo) | Case only | A small piece of the back |
| A thicker front | `FaceStock` | Case, and the acrylic you order | A corner of the case |
| Another number of lights | `Columns`, `Rows` | Everything, **also the software, the supply and the wires** | Better not. The firmware and the app expect 21 x 8 |

The test pieces are in [print/fit-test](print/fit-test). The script below makes new ones from your changed model.

## Two switches

**`DrillLater`** chooses the case. 1 is case B, closed with a pocket behind it. 0 is case A, with an open hole. Hide groups 04 to 06 when you look at case B.

![The two button walls](images/button-options.png)

**The light sensor window** is not a parameter. The last step in the timeline, *Close sensor opening*, fills it. Suppress that step to open the window.

## Common changes

### Another button

**A smaller button needs no change in the model.** Print case B (`case-drill`). The plastic at the button is only 2.4 mm thick there, so drill the hole to the size of your button, starting at the small dent. The nut goes into the pocket behind it, so it must be narrower than 25 mm, measured over its corners. The rim must cover the hole. Try it first in the `button-drill` test piece.

For a larger button, or another pocket:

| Parameter | Now | Meaning |
|---|---|---|
| `SwitchBarrel` | 22 | Thread width of your button |
| `ButtonHoleDia` | `SwitchBarrel + 0.4` | Hole in case A. Must stay smaller than the button's rim |
| `ButtonPocketDia` | 25 | Pocket in case B. Make it wider than the button's nut if you want the nut inside it |
| `ButtonSkin` | 2.4 | Thickness left above the pocket. Must stay between `ButtonMarkDepth` (0.5) and the full wall |
| `ButtonRight`, `ButtonFront` | 39.5, 31.5 | Centre, from the right end and from the front edge |
| `NutEnvelope` | 30 | Room for the nut, measured over its corners |

The full wall is `SwitchWall`, 10.4 mm. It is calculated from the sizes of the case and the light grid, so you cannot type over it. **If your button's thread is short, use case B and a pocket wide enough for the nut.** Then the nut only has to hold `ButtonSkin`. The nearest wire clip slot is 5.1 mm from the edge of the hole, so check it when you make the pocket wider.

### Another power socket

| Parameter | Now | Meaning |
|---|---|---|
| `PortDia` | 12 | Hole. Keep it below the socket's rim, `JackFlange` |
| `PortRecessDia`, `PortRecessDepth` | 14, 2.4 | Step on the outside for the rim |
| `PortLeft`, `PortBottom` | 58.6, 22.5 | Centre, from the left end seen from the front, and up from the base |

The plastic that the nut holds is `BackWall - PortRecessDepth`: 7 - 2.4 = **4.6 mm**. The nut must be clearly wider than `PortDia`.

### Parts that are too tight or too loose

| Parameter | Now | Change it when |
|---|---|---|
| `ClipFit` | 0.20 | Wire clips are too tight (larger) or loose (smaller). Steps of 0.05 |
| `FitGap` | 0.2 | The acrylic, light grid or tabs do not fit the case. It is the gap on each side, and it also changes the button wall |
| `PilotDia` | 1.8 | The small board screws do not hold (smaller) or split the post (larger) |
| `ScrewBore`, `HeadBore`, `HeadDepth` | 4.4, 5.7, 3.33 | The case screws or their heads do not fit |
| `NutFlats`, `NutHeight` | 5.6, 2.5 | The M3 nuts do not fit the light grid. `NutHeight` also moves the pause in the print |
| `FootSize`, `FootWidth`, `FootThickness` | 13.2, 12.7, 3 | You have other rubber feet. `FootSize` is the recess and must be wider than the foot |

If every part is off by the same amount, correct your printer or filament settings first. Never scale the parts, because that also changes the holes.

### Another ESP32 or clock board

**Try the module plate first.** It screws onto the tray as it is, and holds a classic ESP32 board up to 55 x 28 mm and a clock up to 38 x 22 mm, without posts that must match. [The guide shows how](README.md#without-an-expansion-board). The ESP32 must still be a type that the firmware runs on.

If your board needs its own posts, move them. The tray has seven. Their centres are measured from the middle of the board, as you look at the front:

| Posts | Set by | Now |
|---|---|---|
| Expansion board, left pair | `BoardLeft + BoardSpan`, `BoardRise` | 15 left of the middle, 46.5 apart |
| Expansion board, right pair | `AuxX`, `AuxTop`, `AuxPitch` | 34.2 right of the middle, 27.2 apart |
| Clock | `BoardLeft`, `HeaderOffset`, `HeaderDrop` | 69 and 95 left of the middle |

`BoardLeft` moves the clock's posts and the left pair together. **A moved post needs plastic under it.** The tray has large openings, and a post over one of them hangs in the air. Look at the tray from behind after every move, and add a bar in the sketch if there is nothing under a post. Keep one opening free for the panel's wires.

`PostHeight` (8) is the room for solder and wires behind the board. Keep `PostBlend` (3.5) below `PostHeight - CarrierDepth`, which is 4.

### A deeper or thinner case

Change `CaseDepth` (63). **The four screws must change with it:** 5 mm more depth needs screws 5 mm longer. `BoltLength` only changes the drawing of the screw. Keep `BackWall` above 5, because a 5 mm deep channel runs inside it.

### Thicker walls

Change `RimWidth` (6). It is the plastic outside the front opening, so the case grows by twice the change: `RimWidth` 7 makes it 251 x 105 mm. The opening, the light grid and the acrylic stay the same.

- **A 256 mm bed leaves little room.** With 3 mm to spare on each side, 6.5 is the most you can use.
- **The wall at the button gets thicker by the same amount**, 10.4 mm now. Check your button's thread, or use case B.
- `ButtonRight`, `PortLeft` and `PortBottom` are measured from the outside. Raise each by the same amount to keep the button and the socket where they are now.
- The back is a separate number, `BackWall` (7).

Nobody has printed this change.

### A name or logo

The middle of the back is the best place. It is flat and 7 mm thick. Stay within 33 mm above and below its middle line, because the plastic is only 2 mm thick along the two long edges. Stay clear of the power socket and the screws.

Cut the text **0.4 to 0.6 mm deep**, which is two or three layers of 0.2 mm. Draw it on the outside of the back, so that it reads correctly from behind. The back lies on the bed, so use bold letters with lines of at least 1 mm. A small test piece shows if the edges come out clean. This size is our suggestion. Nobody has printed it.

### Another number of lights

This changes nearly everything. Set `Columns` and `Rows` to whole numbers, and `PixelPitch` to the distance between the lights of your panel.

| Size | How it is calculated | 21 x 8 | 32 x 8 |
|---|---|---|---|
| Acrylic width, `FaceW` | `Columns x PixelPitch + 27` | 237 | 347 |
| Acrylic height, `FaceH` | `Rows x PixelPitch + 11` | 91 | 91 |
| Case width, `CaseW` | `FaceW + 12` | 249 | 359 |
| Case height, `CaseH` | `FaceH + 12` | 103 | 103 |
| Tray width, `CarrierW` | `FaceW - 31` | 206 | 316 |

- **More than 21 columns does not fit a 256 mm printer.** At 22 columns the case is 259 mm long.
- **Fewer than 21 columns does not fit the tray as it is.** At 20 columns the clock's outer post runs into the tray's edge. Move the clock first.
- The posts, the six clips and the eight tabs do not move when the grid grows. `TabSpan` (170) sets the distance from the first to the last tab. A long case needs more tabs, or a wider span.
- `PixelSize` (7) must stay well below `PixelPitch`, because the walls between the squares keep the light apart.
- **The small opening for a part between the first two lights** (`DetailX`, `DetailZ`, `DetailWidth`, `DetailHeight`) fits the original panel. Compare it with yours.
- Order the acrylic from a new drawing. The script makes it. If the front is too long for Letter or A4 paper, the PDF gets a larger page and the script says so.
- **The software must change too.** `kPanelCols`, `kPanelRows` and `kWeeks` are in [config.h](../firmware/include/config.h). One column is one week in Goal mode, so also search the firmware and the setup page for 21 and 168.
- **More lights need more current.** Work out the supply, the fuse and the wires again before you turn it on. The figures in the guide are for 168 lights.

An earlier version was rebuilt on screen at 32 x 8 and 32 x 9 without errors. Nobody has printed or assembled those sizes.

## What depends on what

- `PixelPitch`, `Columns` and `Rows` set the acrylic, and the acrylic sets the case, the light grid and the tray.
- `RimWidth` (6), `PlateInset` (4.6) and `FitGap` set the walls, and so the button wall.
- `PlateDepth` (5), `CarrierDepth` (4) and `PostHeight` stack up behind the lights. `CaseDepth` minus that stack and the back wall is the room for boards and wires.
- `FaceStock` (3) is the acrylic. `Reveal` (2.2) is how far the case's edge stands in front of it.
- `FaceRadius` (10) sets all the rounded corners.

Parameters whose comment says *Calculated from* follow the others. Change the ones they come from. The full list is in [PARAMETERS.md](PARAMETERS.md).

## Check after every change

**On the screen**

- [ ] The timeline shows no errors.
- [ ] **Inspect → Interference** finds no parts inside each other, with the bought parts shown.
- [ ] The case fits your printer's bed, with at least 3 mm to spare on each side.
- [ ] A section through the button shows a wall that your button can hold: wall plus nut must be shorter than the thread.
- [ ] The same for the power socket.
- [ ] The nuts in the light grid line up with the four screw holes in the back, and the screws reach through them.
- [ ] The openings in the tray are still free for the panel's wires.

**In the slicer**

- [ ] Each part lies the right way down, as in the [table in the guide](README.md#with-another-slicer).
- [ ] The light grid pauses at the last moment before the nut pockets close. Now that is after the 7.5 mm layer, before the 7.6 mm one: the pockets end at 7.5 mm, `PlateDepth + NutHeight`.
- [ ] The squares are `PixelFilm` (0.4) thick, a whole number of layers.

**With a ruler or caliper, on the print**

| Measure | Should be |
|---|---|
| Case, outside | 249 x 103 x 63 |
| Opening for the acrylic | 237.4 x 91.4 |
| Ten lights in a row, centre to centre, first to eleventh | 100 |
| Button hole, case A | 22.4 |
| Hole for the power socket | 12, and 14 in the step |
| Nut pocket in the light grid | 5.6 wide, 2.5 deep |

Print [the small test pieces](README.md#try-the-fit-first) before a whole case.

## Make new print files

**From Fusion, part by part.** Right-click a body and choose **Save As Mesh**: STL or 3MF, millimetres. For the light grid, export the black part and the 168 squares separately, and load them into the slicer together as one object with two parts. Do not let the slicer arrange the squares on their own.

**With the script.** Export the whole design as STEP, with `DrillLater` set to 0, then:

```sh
pip install -r hardware/source/requirements.txt
python3 hardware/source/build_print_files.py my-model.step
```

Tested with Python 3.13 and the package versions in [requirements.txt](source/requirements.txt). It takes about a minute, and writes over the files in `print/`, `front/` and `cad/addone.step`. It makes case B, the test pieces, the module plate and the printed front itself.

**The script finds the parts by their names**, both in `cad/addone.step` and in a STEP file from the Fusion design. It measures the case, the holes and the acrylic, so you can change their sizes without touching the script. We tried it with a case 4 mm wider and with a 24.4 mm button hole. If the names are gone, it takes the solid closest to the original size and says so.

These things it cannot see. Change them at the top of the file if you need to:

| In the script | When |
|---|---|
| `POCKET_D`, `POCKET_SKIN` | You want another pocket in case B |
| `FRONT_R` | You changed `FaceRadius` |
| `PLATE_POSTS` | You moved the posts for the expansion board and use the module plate |
| `COLS`, `ROWS`, `PITCH` | Another number of lights. Then `PARTS` and the software must change too |

**Bambu Studio.** Right-click a part in the project and choose **Replace with STL** to keep its settings. Then slice again, and check supports and the pause.

## Working with an AI tool

Claude, Codex and similar tools can read this folder and change the STEP file with scripts. They usually cannot open the Fusion file. Something like this is a good start:

> Read `hardware/README.md`, `hardware/CHANGE-THE-MODEL.md` and `hardware/source/build_print_files.py`. I want to use a button with a 16 mm thread and a 20 mm nut. Change the case from `hardware/cad/addone.step` with CadQuery, build new print files, and show me a section through the button. Then go through "Check after every change" and tell me what you could not check.

- **Let it measure.** Ask for sizes read from the new files, not only for pictures.
- **Do not let it guess about power.** Check 5 V, GND and the fuse yourself with the [steps in the guide](README.md#first-power-on).
- **A model that looks right on the screen is not a tested part.** Print the small piece first.

---

3D model and guide: AddOne by Kivraen, [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
