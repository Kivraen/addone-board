# Build an AddOne

AddOne is a light-up board that tracks one habit. Press the button when you have done it today and a light turns on. This folder has everything you need to print, buy, wire and assemble one.

**AddOne is a personal project, shared for free and as it is, without any warranty.** You build, change and use it at your own risk, and it is up to you to check that your board is safe. Nobody has certified the design. As far as the law allows, the maker is not liable for any injury, damage or loss. It was made with a lot of help from AI, so expect some mistakes. This is one example, not the easiest, cheapest or best way to build it. It needs no soldering, for people who don't have the tools. Use the parts and methods you like, change anything, and have fun with it.

**Be most careful with the power wiring.** A mistake there can overheat or start a fire. If you are not sure about a step, ask someone who knows electronics. Keep the coin battery and small parts away from children.

The boards in the photos are real and look the same from the outside. Since then the model got small changes, mostly inside. **At least two boards have been printed from this project, and they work.** The light grid and the wire clips were corrected on 24 December 2026, probably after at least one of those prints, and some parts are still untested ([the full list](#what-nobody-has-tested-yet)). So [try your parts in the small pieces first](#try-the-fit-first). Three marks show how sure each step is:

- **📷 Seen on an original board.** Photos of a working board show it.
- **📐 Worked out in the 3D model.** The sizes fit on screen. Nobody has checked it on a real board yet.
- **⚠ Not tested yet.** Nobody has tried it on a real board. Read these before you start.

![An original AddOne](images/board-lit.jpg)

The parts, from front to back:

![The five layers of an AddOne](images/exploded.png)

| | |
|---|---|
| Finished size | 249 x 103 x 63 mm |
| Printer needed | A bed of 256 x 256 mm or larger. For the acrylic front, it must also **change filament by itself**, such as a Bambu Lab printer with an AMS, because the light grid is printed in two colours. The [printed front with its own squares](#printed) needs no such printer, but nobody has printed one yet. **Your printer is smaller, such as an A1 mini?** Ask a friend, a makerspace or a print service before you buy the parts |
| Filament | About 350 g of PETG, or 400 to 430 g with a printed front. [PLA also works](#petg-or-pla), but print the light grid in PETG |
| Print time | About 12 hours on a Bambu Lab P1S |
| Skills | Stripping and joining small wires, using a multimeter. [No soldering](#joining-the-wires) with the parts listed here |

## Contents

The six steps:

1. [Order the parts](#1-order-the-parts)
2. [Print the case](#2-print-the-case)
3. [Assemble it](#3-assemble-it)
4. [Connect it to a computer](#4-connect-it-to-a-computer)
5. [Set it up](#5-set-it-up)
6. [Use it](#6-use-it)

Extra, for when you need it:

- [Change settings or update](#change-settings-or-update)
- [If something is wrong](#if-something-is-wrong)
- [Good to know](#good-to-know)
- [What nobody has tested yet](#what-nobody-has-tested-yet)
- [Change the design](#change-the-design)

**See it first:** [the whole build on video](https://youtu.be/kxAKPPrTUHc), about 10 minutes, from cutting the panel to the first press. Or [the assembly in 72 seconds](https://kivraen.github.io/addone-board/addone-assembly.mp4), an animation of the 3D model with every wire.

## 1. Order the parts

Choose your front first, then order everything together.

### Choose a front

Choose now, because the front decides which light grid you print. If you want acrylic, order it together with the other parts.

#### Acrylic, like the original

One flat piece of dark, see-through acrylic. You see the lights through it, and it hides the grid when they are off.

| | |
|---|---|
| Material | Transparent gray cast acrylic. The original is **Plasticast 834 Gray Tint** |
| Thickness | 3 mm (sold as 1/8 in) |
| Size | 237 x 91 mm, corners rounded with a 10 mm radius |
| Template | [front-acrylic.dxf](front/front-acrylic.dxf) for the cutter, [front-acrylic.pdf](front/front-acrylic.pdf) to read or print at real size |

**How to order it**

1. Find a shop that laser cuts acrylic: a local plastics or sign shop, a makerspace, or an online service. [SendCutSend](https://sendcutsend.com/materials/acrylic) takes a DXF file and has gray acrylic in 3 mm. It ships only to the US and Canada. [Acme Plastics](https://acmeplastics.com/gray-cut-to-size-acrylic-sheet-cast) cuts transparent gray sheets to size, but its order form starts at 1/2 in (12.7 mm) corners, so ask for 10 mm. We have not ordered from either.
2. Send the DXF. Its unit is the millimetre, so check that their page shows 237 x 91 mm, and not inches.
3. Ask for **transparent** gray, not opaque. Shades differ, and only Plasticast 834 is known to look right. For another one, ask for a sample first and hold it over a lit LED.
4. Leave the protective film on until you assemble the board.

To check the size first, print the PDF at 100% and lay the paper in the printed case. The line under the drawing must be exactly 100 mm long.

The original pieces cost $15 each in a batch of ten in March 2026. One piece alone usually costs more.

**Option, not tested: a light sensor.** The normal board has none. The parts for a version with one are here if you want to experiment: light grid plate 6 of the print project, and a front with a small window, [front-acrylic-sensor.dxf](front/front-acrylic-sensor.dxf) ([pdf](front/front-acrylic-sensor.pdf)). The firmware reads a TEMT6000 sensor on GPIO 34.

#### Printed

The board is designed for the acrylic front. Printing one is an extra, and there are two ways.

**Flat and clear:** [front-clear.stl](front/front-clear.stl) is the same flat piece as the acrylic, 237 x 91 x 3 mm. You can print it from clear PETG, for example. It works, but it does not look as good. Use it with the same light grid as the acrylic, the one with squares (plate 5). This is not how the board was designed, so take it and do whatever you want with it.

**With its own squares:** No acrylic needed. A thin printed face glows where the lights are, and thicker walls behind it keep the squares sharp. **It has been checked in the model and in a slicer, but not yet printed.** So print the test strip first; it takes ten minutes.

**Print the strip and the front after your [first power-on](#first-power-on).** You need a lit LED to judge them.

1. Print [front-test-strip.3mf](front/front-test-strip.3mf) in your chosen colour. Its four squares have faces 0.4, 0.6, 0.8 and 1.0 mm thick. The end with the notch is 0.4.
2. Hold it against a lit LED. You want a clear, even square when lit and a plain surface when off.
3. The full front has a 0.6 mm face. If that square looks good, print it.
   - One colour: [front-printed-one-colour.3mf](front/front-printed-one-colour.3mf) ([stl](front/front-printed-one-colour.stl)). Try dark gray or a translucent filament.
   - Two colours: [front-printed-two-colour.3mf](front/front-printed-two-colour.3mf). Use a light or translucent colour for `face` and black for `light-block`.
4. If another thickness looked better, change `PF_SKIN` in [build_print_files.py](source/build_print_files.py) and run it.

Print it face down, with 0.2 mm layers and no supports. The face takes over the texture of the plate. It takes about 1 h 40 min and 50 g.

### The parts list

Prices were checked on 21 and 22 December 2026, in US dollars, and are for the whole pack. Links are examples, not endorsements, and we earn nothing from them. Where no price is shown, we could not check it. Any part that matches the "must have" column works. The same list is a [spreadsheet](addone-parts.xlsx), with a second page of other choices. **Original** means the maker used it in the original boards.

**What it costs: about $75 to $105 for the special parts.** That is the LED panel, ESP32 set, clock, button, power socket, long M3 screws, lever connectors and the supply. We assume you have the basics at home: a printer and filament, tools, wire, tape, glue, small screws, stick-on feet and a coin battery.

- **About $75:** you already have a 5 V 3 A supply that fits, and buy [two clocks for $8.99](https://www.amazon.com/dp/B07Q7NZTQS) instead of five. Compare their holes with [the tray](#put-the-parts-together) first.
- **About $105:** you buy the supply too, and the original clock pack.

**About $190 if you have none of the small things.** That adds the battery, thin wires, small screws, feet, two spools of filament and about $15 for an acrylic front. Silicone, polyimide tape, 22 AWG wires and tools come on top, because we could not check their prices or they depend on what you have.

Tax and shipping are extra. A printed front needs only filament. Many packs hold parts for more than one board, so a second board costs much less.

| Part | Qty | Must have | Example |
|---|---|---|---|
| LED panel | 1 | WS2812B, 5 V, 8 rows, 10 mm between lights, thin and flexible, 320 x 80 mm. You cut it to 21 columns [before you wire it](#cut-the-panel-first). It needs wires already attached at the DIN end, and a second pair for 5V and GND near the middle. **A plug with loose wires usually comes with it. Keep it**, and check that its 5V and GND wires are 22 AWG or thicker, because all the power goes through them | [BTF-Lighting 8x32](https://www.amazon.com/dp/B088BTXHRG), $17.99. [Two](https://www.amazon.com/dp/B09XWR1Y5K) cost $29.99 |
| ESP32 with expansion board | 1 set | **ESP32:** 30-pin "DevKit V1" type, classic ESP32 (WROOM-32), 4 MB flash, USB, pins already fitted. **Not** S2, S3, C3 or C6. **Expansion board:** for a 30-pin ESP32, marked **HW-777**, with a separate block of 5V, 3.3V and GND pins. [Compare it with the photo](#the-esp32-and-its-expansion-board) first | **Original:** [AITRIP set](https://www.amazon.com/dp/B0B82BBKCY), $8 each, sold as two sets for $15.99 |
| Clock | 1 | DS3231 module that runs on 3.3 V, plus its coin battery, a **CR2032**. A CR2025 is thinner and makes bad contact | **Original:** [blue DS3231 boards](https://www.amazon.com/dp/B09SHRWHQ3), five for $17.99. [CR2032 batteries](https://www.amazon.com/dp/B08ML4X69J), 20 for $8.99 |
| Button | 1 | Goes back up when you let go (momentary). One that locks does not work. Closes a contact while pressed. **Choose it together with the case.** [See below](#the-button) | **Original:** [Gebildet 22 mm, black, without light](https://www.amazon.com/dp/B0CBRF6H8N), two for $9.99 |
| Power socket | 1 | Round DC socket 5.5 x 2.1 mm for a 12 mm hole, with a nut, rated for 3 A or more. [See below](#the-power-socket) | **Original:** [JAMHER with wires, 5 A](https://www.amazon.com/dp/B0G324BGLL), eight for $9.99 |
| Power supply | 1 | 5 V DC, 3 A, safety certified, with a 5.5 x 2.1 mm plug that fits the socket, **not 5.5 x 2.5 mm**. [See below](#the-power-supply) | US: [Mean Well GST18U05-P1J](https://trcelectronics.com/products/mean-well-gst18u05-p1j), $18.07, UL listed. [Other countries](#the-power-supply) |
| M3 x 50 mm screws | 4 | Socket head, head no wider than 5.5 mm | [50 screws and nuts](https://www.amazon.com/dp/B0FS1Q2JQZ), $6.99 |
| M3 nuts | 4 | Standard hex, 5.5 mm across, 2.4 mm thick | In the pack above |
| M2 screws for plastic | 7 | 6 mm long, self-tapping. 8 mm fits too. Four for the expansion board, three for the clock | [25 screws](https://www.zoro.com/zoro-select-screw-thd-roll-m2x091x6mm-l-pk25-1pu81/i/G1205994/), $9.39, for a small Torx screwdriver |
| Acrylic front | 1 | [Cut to order](#acrylic-like-the-original), or [print one](#printed) | See [the front](#choose-a-front) |
| Glue | 1 small tube | Clear **neutral-cure** silicone. For the front and the lever connectors. No super glue: it can leave a white haze on acrylic | [ASI 388, 2.8 oz](https://www.amazon.com/dp/B0063U2RT8) |
| Filament | 350 g | PETG: black for most parts, and a little white or translucent for the squares in the light grid | Bambu PETG [HF black](https://www.bestbuy.com/product/bambu-lab-1-75mm-petg-hf-filament-black/CZTZV9ZS24) and [Translucent clear](https://www.bestbuy.com/product/bambu-lab-1-75mm-petg-translucent-filament-clear/CZTZV9ZPZH), $18.99 each |
| Polyimide (Kapton) tape | | Thin, heat-proof tape that does not conduct electricity. Never metal tape, such as aluminium. It covers the cut edge of the panel, so 5V and GND cannot touch | [1/2 in roll](https://www.amazon.com/dp/B0049KTIAU) |
| Stick-on rubber feet | 4 | 12.7 mm (1/2 in) square or smaller, about 3 mm thick | [AUSTOR assortment](https://www.amazon.com/dp/B07CNQC695), $7.99. Check the height |
| Lever connectors | 5, plus spares | WAGO 221 or the same type, 2-way (221-412), for 24 to 12 AWG. They join two wires without tools. **Buy more than five:** all five are in use, and each unused power wire of the panel needs [its own cover](#prepare-the-wires) | [Pack of 10](https://www.homedepot.com/p/WAGO-221-Series-Lever-Nuts-2-Conductor-Wire-Splicing-Connector-24-12-AWG-10-Piece-221-412K007-000/334552890), $7.47 |
| Plug wires, 22 AWG | 5 | **22 AWG**, with a single female 2.54 mm push-on plug on one end or both, 30 cm or longer. Three take 5V, GND and the data from the panel to the expansion board. Two go to the button | [22 AWG with plugs](https://www.amazon.com/dp/B0CCV1LF31). Choose 1P and 30 cm or longer |
| Signal wires | 4 | Female plug on both ends, 2.54 mm single plugs, about 20 cm long. They go to the clock. For the button they are too short | [ELEGOO set](https://www.amazon.com/dp/B01EV70C78), $6.98 |

**Tools:** multimeter, wire stripper for 28 to 22 AWG, a 2.5 mm hex key for the M3 screws, a small screwdriver or hex key that fits your M2 screws (a small Torx for the ones in the list), a small screwdriver for the screws on the button, scissors, and pliers or spanners for the nuts. Also painter's tape and a marker, to mark the panel's cut and the button hole, and a small hook or pick, to clean out print supports. For case B also a [drill](https://www.homedepot.com/p/BLACK-DECKER-20V-MAX-Lithium-Ion-Cordless-3-8-in-Drill-Driver-with-Battery-1-5Ah-and-Charger-LDX120C/203124591) and a [step drill up to 32 mm](https://www.amazon.com/dp/B0D69RW66Y), $32.95. A step drill is a cone-shaped bit that makes one hole wider step by step. Any drill that its shank fits will do.

### How to use a multimeter

You need two settings. Put the black lead in the socket marked **COM** and the red lead in the one marked **V** or **VΩ**. Never use the socket marked **A** here.

- **Beep test: are two points connected?** Do this only with **no power** on the board. Turn the dial to the sound symbol. Touch the two tips together, and it beeps. Now touch the two points. A steady beep means they are connected. It does not matter which tip goes where.
- **Voltage: how many volts, and which wire is +?** Turn the dial to **DC volts**, a V with a straight line. If it has numbers, choose 20. Hold the red tip on one wire and the black tip on the other, and do not let the tips touch each other. The supply should read about 5. **A minus in front of the number** means that the red tip is on the − wire.

#### Where to put the tips

- **On the LED panel:** on the back, each wire ends in a shiny dot of solder with a name printed beside it: **DIN**, **GND** or **5V**. Touch the dot, not the plastic around the wire. If glue covers it, scrape the glue off. For 5V and GND you can also use a dot with the same name elsewhere on the panel, because all 5V dots are joined, and all GND dots too. This does not work for DIN. **Never use the other end of the wire you are testing:** it always beeps, also when the wire is on the wrong dot.
- **On the ESP32:** each pin comes through the board in a small ring of solder, with its name printed beside it. Hold the board with the metal box at the top and the USB socket at the bottom, facing you. On the 30-pin board in the list, **VIN** is then the last pin at the bottom **left**, and **3V3** the last one at the bottom **right**. The GND pins are one step above each of them. Read the printed name before you trust the place, because other boards differ.
- **On the expansion board:** touch the metal pin itself. The tip must not touch two pins at once.
- **On a lever connector:** a WAGO 221 has [two small test openings](https://www.wago.com/us/products/electrical-interconnect/discover-wire-and-splicing-connectors/221-series-levernuts) beside the WAGO name, one on each side. Push the tip in until it touches metal. If yours has none, take the wire out and touch its bare end, with the power off.
- **On the clock:** touch the solder where the pin comes through the board, beside its printed name: **VCC**, **GND**, **SDA** or **SCL**.

### Buying outside the US

The shop links are mostly American. Any part that matches the "must have" column works, so look for the same words and compare every size. For the supply, there are [links for other countries](#the-power-supply).

| Part | Words to search for | Take care |
|---|---|---|
| LED panel | WS2812B matrix 8x32 flexible, 5 V | 320 x 80 mm, 10 mm between lights |
| ESP32 with expansion board | ESP32 DevKit V1 30 pin, with HW-777 or "30 pin expansion board" | Look-alikes for 38 pins do not fit |
| Clock | DS3231 AT24C32 module, blue | It has a holder for a CR2032. [Its screw holes must fit the tray](#put-the-parts-together), or use the module plate |
| Button | 22 mm momentary push button, screw terminals | The thread must suit [your case](#the-button) |
| Power socket | DC socket 5.5 x 2.1 mm, panel mount, 12 mm, with wires | 3 A or more. Not 5.5 x 2.5 mm |
| Lever connectors | WAGO 221-412 | A hardware store usually has them |
| Plug wires | Dupont wires female, 22 AWG | 22 AWG is about 0.33 mm². 0.34 or 0.5 mm² is right, 0.14 or 0.25 mm² is too thin |
| Acrylic front | cast acrylic, transparent gray, 3 mm, laser cut | Send [the DXF](front/front-acrylic.dxf) |
| Glue | neutral-cure silicone, clear | Not acetic: that kind smells of vinegar |
| M3 screws and nuts | M3 x 50 socket head (DIN 912 or ISO 4762), M3 hex nuts (DIN 934) | Head no wider than 5.5 mm. Nut 5.5 mm across, 2.4 mm thick |
| M2 screws | self-tapping screws for plastic, M2 x 6 | With a coarse, pointed thread, not a machine thread. 8 mm long fits too |
| Signal wires | Dupont wires female to female, 2.54 mm | About 20 cm, for the clock |
| Tape | polyimide or Kapton tape, about 12 mm wide | Must not conduct electricity |
| Feet | stick-on rubber feet | 12.7 mm or smaller, about 3 mm thick |
| Filament | PETG black, and PETG translucent or white, 1.75 mm | Both of the same type |

We have not ordered from shops outside the US.

### Joining the wires

**You do not need a soldering iron with the parts in this list.** The panel, the socket and the plug wires come with their wires attached, the clock has pins, and the original button has screws.

| Wires | Current | How to join them |
|---|---|---|
| 1 to 4: power from the socket to the panel | About 2 A at most | Lever connectors **A** and **B** |
| 6 and 7: power from the panel to the ESP32 | About 0.5 A in short peaks | Lever connectors **C** and **D**, each with a 22 AWG plug wire |
| 5: data for the lights | Almost none | Lever connector **E**, with a 22 AWG plug wire |
| 8 and 9: button | Almost none | Under the button's two screws. The other end has a plug |
| 10 to 13: clock | Almost none | A wire with a plug on both ends |

The currents are worked out, not measured. **We recommend the lever connectors for power and for data.** They are made for up to 20 A, you can check them with a pull, and you can open them again.

**Other ways that work:**

- **Crimp your own plugs.** You put a push-on plug straight onto the panel's wires 5, 6 and 7, so C, D and E are not needed. It takes a crimper for small "Dupont" plugs, such as [this Preciva kit](https://www.amazon.com/dp/B0F485CN38), $33.99, for 28 to 16 AWG. A normal crimper for car or house wiring does not fit these plugs. Try a few on spare wire first, because a bad crimp looks fine and comes loose later.
- **Heat-shrink crimp connectors.** They can take the place of C, D and E. Keep lever connectors for A and B: you measure there, and crimped joints would tie the front half to the case for good. You need a crimper made for them, because the small one for Dupont plugs does not fit, and a heat gun. **The size must fit both wires:** red is usually for [22 to 18 AWG](https://www.lawsonproducts.com/products/butt-connector-22-to-18-awg-red-92822), so it fits 22 AWG wire. Blue is for [thicker wire, 16 to 14 AWG](https://www.lawsonproducts.com/products/butt-connector-16-to-14-awg-blue-1145786), and a thin wire can slip out of it.
  - **They do not open again**, so check which wire is which before you crimp.
  - Pull each joint before you shrink it: no wire may move.
  - Keep the hot air away from the panel, the printed parts and the clock's battery.
- **Solder**, with heat-shrink over each joint. It is as good as the lever connectors if you have done it before. Leave A and B in lever connectors at least until the [first power-on](#first-power-on) has passed, because you open them and measure there.

**You do need to solder** if your panel comes without wires, if your button or socket has bare tabs, or if a wire is thinner than 24 AWG, which is too thin for the lever connectors. Then add rosin-core solder and heat-shrink to your list.

### What each part does

**The electronics**

- **LED panel:** the lights you see. Each light has its own small chip, so one data wire controls all of them.
- **ESP32 board:** the small computer. It remembers your days, reads the button and tells each light what to do.
- **Expansion board:** a holder for the ESP32 with a power pin and a GND pin beside every signal pin, so the parts plug in.
- **Clock and its battery:** keeps the date and time when the board has no power. Without it, the board would not know which day to light up.
- **Button:** you press it when you have done your habit.

**The power**

- **Power supply:** turns the voltage of the wall into 5 V, which the lights and the ESP32 use.
- **Power socket:** the supply plugs in here, at the back. You can unplug the board, and a pull on the cable does not reach the wires.
- **Fuse, only with a supply above 3 A:** cuts the power if a wire makes a short circuit, before the wire gets hot.
- **Lever connectors:** join the panel's wires to the socket and to the plug wires. They open again when you need to take the board apart.
- **Plug wires and signal wires:** the 22 AWG ones go from the panel and the button to the expansion board, the thin ones to the clock. They end in plugs, so you push them onto the pins.
- **Polyimide tape:** covers bare metal, so 5V and GND cannot touch.

**What holds it together**

- **M3 screws and nuts:** pull the light grid and everything on it into the case, from the back.
- **M2 screws:** hold the expansion board and the clock on the tray.
- **Printed wire clips:** keep wires away from the lights and out of the gap when you close the case.
- **Glue:** a few small dots hold the front on the light grid and the lever connectors in place.
- **Rubber feet:** stop the board sliding when you press the button.
- **Acrylic front:** dark, so you see only the lights that are on.

**Things you do not need**

- **Resistors, capacitors and a level shifter:** not needed for the normal build. If the lights flicker, [see here](#if-the-lights-flicker).
- **Module plate, with its cable ties and foam tape:** only if you cannot get the expansion board.

### The LED panel

The board shows 21 columns. The original boards use a standard 8 x 32 panel **cut down to 21 columns**. Sellers, including [Adafruit](https://www.adafruit.com/product/2294), say these panels cannot be cut, and a mistake can ruin the panel. Buy a panel you can afford to lose.

You cut it [before you connect anything](#cut-the-panel-first). **You cannot return it after that**, so first do the [two checks when it arrives](#when-the-parts-arrive).

### The button

There are two cases. They differ only at the button. **Buy the button first, and try it in a [small test piece](#try-the-fit-first) before you print the case.**

| | Case B, drill it yourself | Case A, open hole |
|---|---|---|
| Bambu Studio plate | 1 | 2 |
| Print file | `case-drill` | `case` |
| Button | 22 mm with a nut, or 24 mm snap-in | 22 mm with a nut and a long thread |
| You drill | One hole, the size of your button | Nothing |

**The original button** is the 22 mm Gebildet one in the [parts list](#the-parts-list), the black version without a light. Its rim is 25 mm wide. The seller says it is for panels up to 8 mm, and the full wall here is 10.4 mm. A 22 mm button works in the printed board, in case B with a drilled hole. **⚠ Not tested yet: how well this one's nut grips**, in both cases, so check that.

**Case B.** The top is closed, with a small dent in the middle of the button's place. Behind it is a round pocket, 25 mm wide, and the plastic there is 2.4 mm thick:

![Side view of the button in case B](images/button-section-drill.png)

- **22 mm button with a nut:** a nut that is narrower than 25 mm goes into the pocket and holds the thin part. A wider nut rests on the full 10.4 mm wall, so the thread must be long enough for that, as in case A.
- **24 mm snap-in button:** one for panels of 2.4 mm, such as the [Sanwa OBSF-24](https://paradisearcadeshop.com/collections/joystick-ball-tops-bat-tops/products/sanwa-obsf-24-snap-in-button-black), $2.60, made for panels of 2 to 4 mm. It has no nut. **📐 Worked out in the 3D model.** We have not tried its clips in the 25 mm pocket.
- **Drill it while the case is empty:** a small pilot hole at the dent, from outside. Painter's tape over the spot protects the surface, and you can draw the hole on it with a marker. Then widen it with a step drill to the size of your button, slowly, so the plastic does not melt or crack. The hole must stay smaller than the button's rim. Stop often and try the button. Brush out all the plastic.

**Case A.** The hole is 22.4 mm wide and the wall is 10.4 mm thick:

![Side view of the button in case A](images/button-section.png)

- **Thread:** at least 13.4 mm long below the rim, which is the wall plus a 3 mm nut. If the drawing gives a maximum panel thickness instead, 10.4 mm or more is safe. Most 22 mm buttons say 6 to 10 mm.
- **Rim:** wider than 23 mm. **Nut:** up to 30 mm across.
- **Example that fits on paper:** E-Switch PVS7F2BSS3R1, for panels up to 11 mm ([drawing](https://configured-product-images.s3.amazonaws.com/Datasheets/PVS7.pdf)). In December 2026 the shop we checked sold it only by 20, at about $31 each.

A light in the button is not used.

![Inside of an original case](images/photo-case.jpg)

> **📷 An original case.** The back has a pattern that yours does not have.

### The power socket

The 12 mm hole at the back holds a round socket. The supply plugs in from outside, so a pull on the cable never reaches the wires inside.

![Side view of the power socket in the case](images/power-section.png)

- **Thread:** 12 mm wide or less, and at least 7.5 mm long below the head. That is the 4.6 mm wall plus the nut.
- **Head:** 14 mm wide or less, so it sits in the step. A wider head stays on the outside of the wall, and then the thread must be 10 mm long.
- **Rating:** 3 A or more.
- **Nut:** it must be clearly wider than the 12 mm hole. The model has 13 mm, which leaves only a narrow edge, so tighten it gently.

> **📐 Worked out in the 3D model.** The model is drawn around the original socket, the JAMHER one in the [parts list](#the-parts-list). Try yours in the `power-hole` test piece.

### The ESP32 and its expansion board

![Inside of an original board](images/photo-inside.jpg)

> **📷 Seen on an original board.** The tray in this photo is an older version. The ESP32 plugs into an expansion board marked **HW-777**, and that board screws to the tray. The clock screws to the small group of posts at the other end.

The expansion board gives every signal pin its own GND and power pin, so the button and clock just plug in. The 5 V from the panel goes to a separate block of eight pins, next to the D13 row:

![The 5V and GND pins on the expansion board](images/expansion-power-pins.png)

> **📷 Seen on an original board.** The red and black wires sit on the two pins nearest D13. A photo shows 5V printed at that end of the inner row and a 3 V label at the other end. Boards that look alike can differ, so [check yours with a multimeter](#prepare-the-wires) before you connect it.

- **Its screw holes must fit the tray.** The four posts are not a rectangle: two are 46.5 mm apart, the other two 27.2 mm apart, with 49.2 mm between the pairs. **📐 Measured in the 3D model.** Some boards that look alike have holes in a 60 x 50 mm rectangle. Those do not fit.
- **No matching board, or it fails the [multimeter check](#prepare-the-wires)?** Use the [module plate](#without-an-expansion-board) instead.

### The power supply

> **📷 From the maker of the original boards.** The 5 V supply feeds the LED panel. The panel's second pair of 5V and GND wires feeds the ESP32. So the current for the lights never goes through the ESP32. The ESP32's USB is only for setup and testing.

- **Size:** 5 V and 3 A is enough. The lights and the ESP32 together should need 2 A at most. This is worked out, not measured. The original boards were planned with a 5 V 6 A supply.
- **A supply above 3 A needs a fuse:** put a 3 A in-line fuse in the red wire, close to the socket. The fuse protects the wires.
- **Use a 5 V supply.** Plugs for 9 V and 12 V often fit too, but the higher voltage burns out the lights and the ESP32. Check the label before you plug it in.
- **The plug must match the socket:** 5.5 mm outside and 2.1 mm inside. Plugs with 2.5 mm inside look the same but make bad contact and can get hot.
- **+ in the middle** is usual, and the supply shows it with a small drawing. You measure it before you connect anything.

These are all 5 V 3 A, 5.5 x 2.1 mm, + in the middle. Prices and stock are from December 2026. We have not run a board on them.

| Where | Supply | Price | Note |
|---|---|---|---|
| US | [Mean Well GST18U05-P1J](https://trcelectronics.com/products/mean-well-gst18u05-p1j) | $18.07 with tariff | UL 62368-1 listed |
| Any country | [Phihong PSC15R-050-R](https://www.digikey.com/en/products/detail/phihong-usa/PSC15R-050/5247152) | $12.41 | cULus and CE. **The wall plug is sold separately:** RPA (US), RPE (EU), RPK (UK) or RPS (Australia). Check that it fits this supply before you order |
| EU | [Mean Well GST18E05-P1J](https://www.tme.com/us/en-us/details/gst18e05-p1j/plug-in-power-supplies/mean-well/) | $14.10 before tax | EU plug |
| UK | [Mean Well GST18B05-P1J](https://uk.farnell.com/mean-well/gst18b05-p1j/adaptor-ac-dc-5v-3a/dp/2815861) | £21.95 before VAT | Needs a figure-8 mains lead |

For another one, look for your country's safety mark (UL or ETL, CE, UKCA, RCM) and IEC 62368-1 on the label. A bigger supply does not make the board better.

Any supply that meets the sizes and ratings above will do. The original socket is made for up to 5 A, so a bigger supply is only safe with the fuse.

### When the parts arrive

Check these before you print or cut anything, while you can still send parts back:

- [ ] **LED panel:** hold it with the lights facing you and the plug marked DIN on the left. The arrows must start at the **top left**. If they start at the bottom left, the software shows everything wrong on it. Send it back.
- [ ] **Its wires:** three at the DIN end, and a pair for 5V and GND near the middle, less than 21 columns from the DIN end. Without them you have to solder.
- [ ] **LED panel, once more:** touch the multimeter's probes to 5V and GND on the panel. If it keeps beeping, the panel has a short circuit. Send it back. A beep that stops at once is fine.
- [ ] **Expansion board:** it says HW-777 and has [the separate block of 5V, 3.3V and GND pins](#the-esp32-and-its-expansion-board). Measure its screw holes with a ruler: one pair 46.5 mm apart, the other 27.2 mm, with 49.2 mm between the pairs. If they do not match, print the [module plate](#without-an-expansion-board) as well.
- [ ] **ESP32:** it has 30 pins and fits the expansion board with the same pin names side by side.
- [ ] **ESP32 over USB (optional):** a dead one is a nuisance to find later. Plug it into a computer on its own, with a USB data cable. Open [the setup page](https://app.justadd.one/setup/) in Chrome or Edge and press the button to connect. If [a line for the board](#choose-your-board-in-the-small-window) shows up in the small window, its USB works. Then close the page.
- [ ] **Button:** screw its nut on and off. Measure the thread below the rim, and choose [the case that fits it](#the-button).
- [ ] **Power supply:** its label says 5 V. Plug it into the loose socket, with nothing else connected and the socket's wires or tabs apart. The multimeter must read 4.75 to 5.25 V, with + from the middle pin. Then unplug it.
- [ ] **Four M3 nuts** are in the house. The light grid's print stops and waits for them.

## 2. Print the case

### Try the fit first

The case takes almost five hours, so first check that the button and socket you bought fit. [These five small STL files](print/fit-test) are pieces cut out of the real parts. Print the ones you need with [these settings](#settings).

- **`button-hole` (case A):** the button goes in, and its nut turns onto the thread on the other side of the 10.4 mm wall.
- **`button-drill` (case B):** drill it as [described above](#the-button), and try your button in it.
- **`power-hole`:** the socket's head sits in the step, and its nut turns onto the thread on the other side.
- **`nut-slot`:** an M3 nut fits in from the side, and a screw reaches it.
- **`clip-slot-and-post`:** print the wire clips first (plate 4). A clip slides into the slot. An M2 screw holds in the post.

If something does not fit, please tell us in [Discussions](../../../discussions) before you print the rest.

### With Bambu Studio

Open [addone-bambu-studio.3mf](print/addone-bambu-studio.3mf) **as a project**, so its settings and pauses stay. It was saved by Bambu Studio 2.9, so update yours first if it complains. It is set up for a **P1S** with a 0.4 mm nozzle, a textured PEI plate and Bambu PLA Basic. We recommend PETG, [and here is what to change](#petg-or-pla).

![The six plates of the project](images/bambu-plates.png)

| Plate | Print it? | Filament | Time |
|---|---|---|---|
| 1 · Case B, drill it yourself | Yes, or plate 2 | 255 g | 4 h 45 min |
| 2 · Case A, open button hole | Instead of plate 1 | 254 g | 4 h 40 min |
| 3 · Tray | Yes | 23 g | 1 h |
| 4 · Six wire clips | Yes | 8 g | 45 min |
| 5 · Light grid | Yes | 59 g dark, 6 g translucent | 5 h 20 min |
| 6 · Light grid for a light sensor | Only for the [untested sensor option](#acrylic-like-the-original) | | |

So for this guide, print plates **1, 3, 4 and 5**.

1. **Start with plates 4 and 3**, because they are small. Take the supports and the brim off one clip, then slide it into the empty tray, narrow end of its foot first, and press at the foot. It should be a firm fit. Stop if the plastic turns white or the slot spreads.
2. [Choose the case](#the-button) that suits your button, and [try the button and socket](#try-the-fit-first) before you print it.
3. For plate 5, filament 1 is dark and filament 2 is translucent. The printer changes filament by itself, so you need an AMS. **Have the four M3 nuts ready before you start**, because they go in [during this print](#the-nuts-go-in-during-the-print).
4. Take off the supports: in the case's button opening or pocket, in the step around the power hole, in the four feet squares, and under each clip. A small hook or pick gets out what your fingers cannot reach. Do not press on the thin skin over the pocket of case B.
5. Trim the brim around each clip's foot, so it slides into the tray.

![Supports in green and brim in orange](images/support-preview.png)

The case is 249 mm long. Keep it in the middle of the plate and leave its brim off. For another Bambu Lab printer, choose it at the top left and check that the pause is still there. The A1 mini is too small: ask a friend, a makerspace or a print service.

#### The nuts go in during the print

The light grid's print **stops by itself** after the 7.5 mm layer, before the 7.6 mm one. Do not take the print off the bed.

1. Lay one M3 nut flat in each of the four corner pockets.
2. Check that each nut sits below the top of the print, so the nozzle cannot hit it.
3. Press resume. The printer closes the pockets over the nuts.

![The light grid at the pause: one nut is in its pocket, the next one goes in from above](images/nut-pause.png)

*A 3D render of one end of the grid at the pause. The other end has two pockets as well.*

<details><summary>Missed the pause?</summary>

You do not have to print it again. Each pocket stays open on the side that faces the middle of the grid. Slide the nut in there until you see its thread through the screw hole. It is a close fit.

![A nut going into its slot from the side](images/nut-slot.png)

</details>

**Look at the clips after you bend them.** They print standing up, so a crack would start where the thin arm joins the foot. If one cracks, print [the clip that lies on its side](print/wire-clip.3mf), with supports on. It is the same shape.

### With another slicer

Print one of each, and six wire clips. Every file already lies the right way down, so do not rotate it. The 3MF and the STL hold the same shape, and it is the same shape as in the Bambu Studio project.

| Part | File | Side on the bed | Supports |
|---|---|---|---|
| Case B, drill it yourself | [case-drill.3mf](print/case-drill.3mf) · [stl](print/case-drill.stl) | Back | On |
| or: case A, open button hole | [case.3mf](print/case.3mf) · [stl](print/case.stl) | Back | On |
| Tray | [electronics-tray.3mf](print/electronics-tray.3mf) · [stl](print/electronics-tray.stl) | Flat side | Off |
| Six wire clips | [wire-clip.3mf](print/wire-clip.3mf) · [stl](print/wire-clip.stl) | On their side | On |
| Light grid, black with translucent squares | [light-grid-two-colour.3mf](print/light-grid-two-colour.3mf) | Front | Off |
| or: light grid without squares, for the printed front with its own squares | [light-grid.3mf](print/light-grid.3mf) · [stl](print/light-grid.stl) | Front | Off |
| Only without an HW-777 board: module plate | [module-plate.3mf](print/module-plate.3mf) · [stl](print/module-plate.stl) | Flat side | Off |

**You may not need the module plate.** Print it only if you cannot get an expansion board marked HW-777, [see above](#the-esp32-and-its-expansion-board).

### Which light grid?

![The light grid of an original board, without its acrylic](images/photo-light-grid.jpg)

> **📷 Seen on an original board.** The grid is black, with a thin white square in front of each light. The squares spread the light, so you do not see the bare LED.

- **For an acrylic front, print the two-colour grid.** It is plate 5 of the project. In the separate file, use black for `grid` and translucent or white filament for `white-squares`. The squares are only 0.4 mm thick, and share their layers with the grid, so you need a printer that changes filament by itself. **Print it in PETG**, both the black part and the white squares, because it sits closest to the LEDs. Never mix PETG and PLA in it, because they do not stick to each other well. The project is set to PLA, so [change both filaments first](#petg-or-pla).
- **For the printed front with its own squares, print the grid without squares.** That front has its own thin face over each light. The flat clear front needs the grid with squares.

**Look at the back of the grid.** Along each long edge, 17 small channels must be open to the outside, 34 in all. Eight more end at the tabs that go into the case. They are closed on purpose, so leave those. Each is 1.6 mm wide and 1.5 mm deep. You can see them in [this picture](images/nut-pause.png). **Files downloaded up to 25 December 2026 may have a thin wall across each of them.** If you printed one of those, cut the 34 walls away before the panel goes in, or print the grid again. Lay the grid flat on a table. Flush cutters are safer than a knife. With a knife, cut away from your hand. Nobody has tried the cutting yet.

### Settings


The Bambu Studio project has these filled in:

- **Material:** PLA. [Change it to PETG](#petg-or-pla) if you can. Print the grid itself in black so light does not leak between squares.
- **Layers:** 0.2 mm for the case, 0.16 mm for the tray and clips. The light grid has a first layer of 0.2 mm and then 0.1 mm.
- **Strength:** 3 walls, 5 top and 3 bottom layers, 15% infill. 0.4 mm nozzle.
- **Supports:** normal, snug style. Only the case and the clips need them.
- **Nuts in the light grid:** only the Bambu Studio project has the pause. The separate files have none, also when you open them in Bambu Studio. Add a pause after the 7.5 mm layer, before the 7.6 mm one, and [put the nuts in there](#the-nuts-go-in-during-the-print).

These settings are a starting point. All six plates slice without errors, and at least two boards have been printed from this project.

### PETG or PLA?

**We recommend PETG**, because the LEDs make some heat inside a closed case and PETG stays firm at a higher temperature. It matters most for the light grid, which sits closest to them. The original boards did not get noticeably hot, so PLA can work too for the other parts. PLA starts to soften at about 50 to 60 °C. Keep either one out of a hot car, off a sunny window sill and away from heaters.

The project is set up for PLA. To print it in PETG, in Bambu Studio:

1. Open the project and click the first filament. Choose the preset for your PETG, such as **Bambu PETG HF**.
2. Do the same for the second filament, such as **Bambu PETG Translucent**. Change both, never only one.
3. Keep the **textured PEI plate**. The presets set the temperatures, 245 °C for the nozzle and 70 °C for the plate with these two. Leave layers, walls, supports and the pause as they are.
4. If it warns that the plate is warm for this filament, open the printer's door and lift its lid while printing.
5. Slice again. Check that plate 5 still pauses for the nuts, after the 7.5 mm layer, before the 7.6 mm one.
6. Dry the filament first, or you get strings. Bambu says 8 hours at 70 °C.

Print the [small test pieces](#try-the-fit-first) in the same filament, because PETG can come out slightly different. Its supports can also hold on more tightly.

> **⚠ Only partly tested.** The light grid has been printed in PETG. The case, tray and clips have not, as far as we know. All six plates slice with these two presets: about 345 g and 12 hours for one board.

## 3. Assemble it

Cut the panel first, then prepare the wires, put the parts together and connect the wires. The case stays open until the software is installed and everything works.

"Front", "left" and "right" always mean as you face the finished board.

**[Watch a real build](https://youtu.be/kxAKPPrTUHc)**, about 10 minutes. It shows how one board was built. The first 30 seconds and the voice are made with AI; the build itself is filmed. Where it differs, follow this guide: use lever connectors and not its blue crimp connectors, 6 mm tray screws, and clear silicone for the front. **It does not show the multimeter checks. Do them all, as written here, before the power goes on.**

**[Watch the animation](https://kivraen.github.io/addone-board/addone-assembly.mp4)**, 72 seconds. Every wire in it goes to the pin in the [wiring table](#connect-the-wires). It is an animation, so it leaves some things out:

- the four nuts, which go in [while the light grid prints](#the-nuts-go-in-during-the-print)
- setting the software up and testing, before you close the case
- the plug at the panel's DIN end, the covers on unused pins and wires, the glue and the rubber feet

It shows case A, with the button hole open. It puts the clips in after the tray, which also works. When the animation and the text differ, follow the text. The pictures with a caption at the bottom are from an earlier film.

### Cut the panel first

**Do this with nothing connected to the panel.** Never cut a panel that has power.

![Cut after column 21, counting from the DIN end](images/panel-cut.png)

1. Look at the arrows once more. With the lights facing you and the DIN end on the left, the first light must be at the **top left**.
2. Count 21 columns **from the DIN end** and mark a straight line halfway between columns 21 and 22. It is 210 mm from the DIN end. A strip of painter's tape along the line gives you a straight edge, and a marker shows up well on it. Peel it off after the cut.
3. Check both sides along the line. If a part or a soldered wire sits on it, stop.
4. Cut along the line with sharp scissors. **Keep the end with DIN.** You do not need the other piece.

**Make the cut safe.** The panel carries 5 V and GND on thin layers of copper. At the cut, the two can touch and make a short circuit, which can overheat.

5. Look at the edge under a bright light. Trim any loose copper.
6. Use the multimeter to check that 5V and GND are **not** connected. If it keeps beeping, do not use the panel until you have found and removed the contact.
7. Cover the whole cut edge with polyimide tape, on both sides.
8. Measure 5V and GND once more after taping.

**Optional:** the multimeter cannot find a broken light. If you have a separate tester for WS2812B lights, try the whole panel with it before you cut.

> **📷 From the maker of the original boards.** Cut the panel before you wire it. **📐 Worked out in the 3D model.** The cutting line, and that a 210 x 80 mm piece fits. The steps come from how these panels are laid out. They are not a record of how the originals were cut, but photos of an original show the same result: the DIN end is kept and the middle power wires are still there.

### Prepare the wires

The numbers are the ones in [the wiring table](#connect-the-wires).

1. **Set up the expansion board.** Plug the ESP32 into it, and check that each pin name matches on both boards. Put its yellow jumper on **3V3**. Never plug anything into its own USB or round power sockets.

   **Find the 5V pin with the multimeter, with nothing powered.** It is in the [separate block of eight pins](#the-esp32-and-its-expansion-board) next to the D13 row, on the side of the ESP32. Use the pin nearest to D13. The right pin beeps with the ESP32's own **VIN** leg, and does **not** beep with its **3V3** leg. The pin beside it, at the edge of the board, is GND and beeps with the ESP32's GND leg. **If you hear anything else, stop and do not connect 5V.** Look for the right pin again, or build it [without this expansion board](#without-an-expansion-board). Mark both pins with paint or a pen.

   **Then cover the other three pins of the inner row**, one 5V and two 3.3V, with empty push-on plugs or tape. Now the red plug fits on only one pin of that row.

   **Check the yellow jumper the same way.** The power pin (**V**) beside D21 must beep with the ESP32's **3V3** leg and must **not** beep with **VIN**. The clock gets its power there, and 5 V can damage it and the ESP32.

   **The same row of pins also has 3.3V.** 5 V on a 3.3V pin destroys the ESP32. The yellow jumper does not protect you: it only sets the power pins (V) beside the signal pins.
2. **Cut the plug wires.** Take the five 22 AWG wires, three for the panel and two for the button, and cut the plug off one end, if they have two. Each now has a plug on one end and a bare end.
3. **Learn the lever connectors.** Strip 11 mm of the wire. Lift the lever, push the wire all the way in, and close the lever. Put one wire in each opening, and pull it gently to check. **The panel plug's 5V and GND wires must be 22 AWG or thicker**, because they carry the power for the whole board. The size is often printed on the wire or named in the listing. If they are thinner, or you cannot find out, get a plug with 22 AWG wires.
4. **Add the plugs to the panel's wires.** Join a plug wire to each of these: the middle pair's 5V in connector **C** (wire 6), the middle pair's GND in **D** (wire 7), and the DIN wire in **E** (wire 5). The loose wires of the panel's plug often have no letters. Plug them into the panel, with nothing powered: the DIN wire is the one that beeps with the DIN dot on the back of the panel. **C and D belong on the pair in the middle of the panel, not on the plug at the DIN end.** Go by the letters printed on the panel, not by the colours.
5. **Make the wires long enough.** You must be able to lay the open grid beside the case later, so plan 30 cm for the button and for the power socket. The socket's wires have bare ends for connectors A and B. If they are too short, add a piece of 22 AWG wire with a spare lever connector, after they are through the hole and the nut.
6. **Cover the panel's unused wires.** The DOUT plug is gone with the piece you cut off, but some panels have more pairs of 5V and GND. All are joined inside the panel, so **unused pairs are live when the board is on**. Put every unused 5V, GND and DOUT end **alone** in a spare lever connector. None left? Cut the bare metal off and cover the end with heat-shrink or several layers of electrical tape, each wire on its own.
7. **Connect the button.** With the multimeter, find the two contacts that beep **only while you press**. They are often marked C and NO. Leave any others empty. Strip 15 mm of each button wire, twist it, fold it double, and clamp it under the screw of one contact. No loose strand may touch the other screw. Pull gently.
8. **Find + and − on the socket.** Hold the bare ends of its two wires apart. Plug the supply into the loose socket, with nothing else connected. Measure which wire is +. It must read 4.75 to 5.25 V. Unplug, and mark +. Do not trust the colours. If your socket has tabs instead of wires, measure the tabs, unplug, and only then solder: red to +, black to −. Cover each tab with heat-shrink, also a third one that stays empty.
9. **Label three plugs** from the panel: **5V** (wire 6), **GND** (wire 7) and **GPIO 5** (wire 5). On this first build they stay off until the software is installed and you have measured the power. On a finished board they stay on, [also with USB](#if-you-ever-need-usb-again).

> **📷 From the maker of the original boards.** The path of the power and the 5V and GND pins on the expansion board are the ones used in the original boards. **📐** The signal pins are the ones in the software. The lever connectors, the power socket and the steps here are ours and new, so each step has a check. Espressif also says to use [only one power source at a time](https://docs.espressif.com/projects/esp-idf/en/v3.3.3/get-started/get-started-devkitc.html) on the ESP32 board.

### Safety

A loose or thin power wire can get hot. Please do all of these:

- **Work unplugged.** Change wires only when the supply and USB are both disconnected.
- **Use one power source at a time.** Never connect the ESP32's USB while the main supply is connected.
- **The supply goes to the panel, never to the ESP32 or the expansion board.** They are not made for the current of the lights.
- **Use a 5 V 3 A supply**, or a bigger one with a [3 A fuse](#the-power-supply).
- **Keep the clock on 3V3.** 5 V can damage the ESP32.
- **Leave no loose wire ends.** Cover every unused 5V, GND or other wire end on its own.
- **Join power wires only in lever connectors, or with solder** covered by heat-shrink. For wires 6 and 7, [crimp connectors of the right size](#joining-the-wires) work too. Do not twist and tape. No bare copper may show outside a joint.
- **If you change the firmware, do not raise `kLedCurrentLimitMa`.** It limits the current for the lights, and the socket and wires here are not made for more.
- **Use only AddOne firmware with this supply.** It keeps the lights dim enough to need about 1.5 A at most (worked out, not measured). With another program they could ask for about 10 A. That overloads the wires and the supply.
- **Never run the clock on 5V.** Many blue "ZS-042" boards then try to charge the battery, which is dangerous with a normal CR2032. On 3.3 V there is little or no charging. To be sure, remove the small resistor marked **201** from the clock board. [Read about the problem](https://forum.arduino.cc/t/ds3231-cr2032-vs-lir2032-warning-is-your-module-killing-the-battery/557346).

### Put the parts together

1. **Light grid.** Its four nuts are already inside, from [the pause in the print](#the-nuts-go-in-during-the-print). Check that you see each thread through its screw hole.

   ![Back of the light grid](images/light-grid-back.png)

2. **LED panel.** Lay the grid on its face and place the panel on it, lights down, one light in each square. The first light, next to DIN, must be at the **top left** seen from the front. That is the top right as you look at the back. The data runs down the first column and up the second. The cut edge goes on the other side. Check that its tape still covers all of it on both sides, because the tray hides it later. There is about 1 mm to spare at each end.

   ![The panel goes into the back of the light grid](images/step-1-panel.jpg)

3. **Tray.** Put the tray over the panel, posts facing you, and snap it under the eight tabs. It holds the panel flat. Lead the panel's wires out through an opening in the tray. If a wire or connector gets trapped under the tray, move it; do not press harder.

   ![The tray goes onto the back of the panel](images/step-3-tray.jpg)

4. **Clips.** Slide the six wire clips into the slots of the tray: three from above, three from below, until they sit flush. You can also do this before the tray goes on. Once the grid is in the case, there is no room for it.

   ![Three clips from above, three from below](images/step-2-clips.jpg)

5. **ESP32 and clock.**
   1. Screw the expansion board to the four middle posts of the tray with M2 screws. The ESP32 stays plugged in, unless it covers a screw. If you take it out, check the pin names again when you put it back.
   2. Put the battery in the clock now, with its + side where the holder shows a +. Then screw the clock to the three small posts at the end beside the panel's DIN plug.

   3. Fix lever connectors C, D and E to the bars of the tray with a dot of silicone each, away from the two boards. The levers must be free to open. Let the silicone set before you pull on the wires. There is about 40 mm of room behind the tray.

   ![The tray with the boards and the wire clips](images/tray-with-boards.png)

   The photo of [an original board](#the-esp32-and-its-expansion-board) shows the same two boards in place. It was opened for testing over USB, so the supply is missing. The two uncovered wire ends at the bottom right are live even then. Yours must be covered.

6. **Case.** The supply stays out of the wall.
   1. **For case B, drill the button hole now**, [as described above](#the-button).
   2. **Button:** pass its wires through the hole on top, from outside. Slide the nut over the wires from inside and tighten it by hand and a little more, so the plastic does not crack. A snap-in button has no nut and clicks when you push it in.

      ![The button goes into the top from outside, and its nut goes on inside](images/case-button.jpg)

   3. **Socket:** do the same through the hole at the back.

      ![The power socket goes into the back from outside](images/case-socket.jpg)

      These two pictures are 3D renders of case A, with the wires left out. In yours, the wires go through the hole and the nut first.
   4. Pull gently on both. They must not turn or move.
   5. Glue the two lever connectors to the inside of the back wall with a dot of silicone each, levers facing you, so they do not hang from the panel's wires. Keep glue out of the openings, and let it set before you go on.

### Connect the wires

**Every wire has a number.** The numbers in the pictures and the table are the same. You can print this page and tick them off. Do this with the front half beside the case and **no power anywhere**.

![Every plug on the expansion board, with its number and pin name](images/wiring-pins.jpg)

![The same wires on the back of the tray, with both ends numbered](images/wiring-back.jpg)

On the expansion board, each signal pin has three pins in a line: **S** is the signal, **V** is power (3.3 V, set by the yellow jumper) and **G** is GND. The board prints S, V and G at the end of the rows. The pins D22, D21, D5 and D33 are GPIO 22, 21, 5 and 33.

| Wire | From | To | How |
|---|---|---|---|
| **1** red | Power socket **+** | Lever connector **A** | Lever |
| **2** black | Power socket **−** | Lever connector **B** | Lever |
| **3** red | Panel, DIN end: **5V** | Lever connector **A** | Lever |
| **4** black | Panel, DIN end: **GND** | Lever connector **B** | Lever |
| **5** green | Panel, DIN end: **DIN** | **D5**, row **S** | Lever connector **E**, then a push-on plug |
| **6** red | Panel, middle pair: **5V** | [Power block](#the-esp32-and-its-expansion-board), inner row, the **5V** pin nearest D13 | Lever connector **C**, then a push-on plug |
| **7** black | Panel, middle pair: **GND** | Power block, outer row, the **GND** pin nearest D13 | Lever connector **D**, then a push-on plug |
| **8** purple | Button, one contact | **D33**, row **S** | Push-on plug |
| **9** black | Button, other contact | **D33**, row **G** | Push-on plug |
| **10** pink | Clock **SCL** | **D22**, row **S** | Push-on plug |
| **11** teal | Clock **SDA** | **D21**, row **S** | Push-on plug |
| **12** orange | Clock **VCC** | **D21**, row **V** | Push-on plug |
| **13** black | Clock **GND** | **D21**, row **G** | Push-on plug |

**Three pins of the power block stay empty and covered:** the second 5V pin and both 3.3V pins, marked with a red cross. **The yellow jumper sits on 3.3V**, over the pins marked 3.3V and V.

Your wires can have other colours, so go by the names and numbers. The button's two contacts can be swapped.

> **These two are 3D renders**, checked wire by wire against the table. The path of the power, D33 for the button, D21 for the clock and the jumper also match [a photo of an original board](#the-esp32-and-its-expansion-board). They leave out lever connectors C, D and E, the plug at the panel's DIN end, the covers on the unused pins and the extra wire length you need. The print on your boards and panel can differ, so also do the multimeter checks below.

**Power goes through the panel.** Panels usually have a plug with DIN, 5V and GND at the input end, and a second pair of 5V and GND wires near the middle. The supply goes to the plug that also has DIN. The ESP32 gets its power from the second pair, called the middle pair here. On the cut panel, that pair is closer to the cut edge. Colours differ between panels, so go by the letters printed next to the solder points. On the original, GND is white at the DIN end and black in the middle pair.

**Keep the plug on the panel's DIN end.** Use the plug with loose wires that came with the panel. If none came with it, or its wires are too thin, buy a matching 3-pin plug. Its DIN wire goes to GPIO 5, and its 5V and GND wires go to the supply. **The loose wires have no letters, so check them.** Do it before they go into the lever connectors, with nothing plugged into the wall or USB. The bare end of wire 3 must beep with the panel's 5V and wire 4 with its GND. If they do not, the wires of your plug are in another order: find the right ones the same way. The wrong way round can burn the panel.

The same connections as a schematic:

![Wiring diagram](images/wiring.png)

**Now connect the clock (wires 10 to 13), the button (8 and 9) and the power (1 to 4), in this order. Leave wires 5, 6 and 7 off**, with their plugs apart and touching nothing. They wait for the [first power-on](#first-power-on), after you have measured the power. **The supply stays out of the wall too.**

Leave enough wire to lay the front half beside the case. Put loose wires in the clips. **Do not close the case yet**, because it has no opening for USB.

### Without an expansion board

Use this only if you cannot get an HW-777. Print the module plate, and use any classic ESP32 board up to 55 x 28 mm with pins fitted, and a clock up to 38 x 22 mm.

![Module plate, seen from the back](images/inside.png)

You also need four cable ties, 2.5 mm wide, some double-sided foam tape, about 1 mm thick, and one 3-way lever connector (WAGO 221-413).

1. Note which pin is which on the ESP32 before you turn it over.
2. Stick the ESP32 and the clock to the plate with foam tape. The ESP32's metal box faces the plate and its pins face you. Its USB port points down, over the notch.
3. Pull two cable ties through the slots around each board. Snug is enough.
4. Screw the plate to the four middle posts of the tray with M2 screws. The clock goes on the side of the button.
5. The 3-way lever connector is there because an ESP32 has only a few GND pins. The thin wires in it must be 24 AWG or thicker.

| Extra lever connector | Wires in it |
|---|---|
| Second GND, 3-way | A second ESP32 GND pin, button, clock GND |

The clock's VCC goes straight to the ESP32's 3V3 pin. The panel's middle pair goes to the ESP32's 5V (or VIN) and its first GND pin. All signal pins stay the same.

> **📐 Worked out in the 3D model.** With boards of these sizes there is over 12 mm free behind the pins.

## 4. Connect it to a computer

### Check everything before the first power

Do this with **USB and the supply unplugged**, and before you connect either of them. You have done most of it on the way. This is the whole list in one place. If one line is not right, stop there and find out why.

[How to use a multimeter](#how-to-use-a-multimeter). "Beep" means a steady beep. A short one that stops at once does not count.

- [ ] **Panel:** 5V and GND do **not** beep together. The cut edge got its tape on both sides before the tray went on.
- [ ] **5V pin:** the pin you marked on the expansion board beeps with the ESP32's VIN, and **not** with 3V3.
- [ ] **GND pin:** the pin beside it beeps with the ESP32's GND.
- [ ] **Between those two pins:** no beep.
- [ ] **Clock and yellow jumper:** the clock's VCC beeps with the ESP32's 3V3, and **not** with VIN or GND. The clock's GND beeps with the ESP32's GND.
- [ ] **Power wires:** connector **A** beeps with the panel's 5V, and **B** with its GND. [Where the tip goes](#where-to-put-the-tips).
- [ ] **Socket:** the wire you marked **+** is in connector A together with wire 3. The other one is in B with wire 4.
- [ ] **Button:** at the ESP32, D33 and GND beep together only while you press. 3V3 and GND **never** beep together, pressed or not.
- [ ] **Covers:** the other three pins of the power block's inner row and every unused wire of the panel are covered, each on its own. No bare copper shows at a connector.
- [ ] **Wires 5, 6 and 7** are off the expansion board, and their plugs touch nothing.

The plugs of wires 6 and 7 get their own check later, in [First power-on](#first-power-on), when you connect them.

### Plug in USB

The case is open, and the front half lies beside it.

1. **Take the 5 V supply out of the wall.** Never connect USB and the supply at the same time.
2. **Check that wires 5, 6 and 7 are off** the expansion board, and that their plugs touch nothing. The panel must not get any power now.
3. Plug a USB **data** cable into the **ESP32's own USB port**, not into one on the expansion board, and into the computer. The set in the parts list has a **USB-C** socket. Other ESP32 boards often have micro-USB. Some cables only charge, and then the computer does not see the board.
4. Open [the setup page](https://app.justadd.one/setup/) in Chrome or Edge. It first asks how you want to use the board: with the app, where you sign in with your email, or without an account. The lights stay dark while you do this.

5. Click **Connect board** on the page, and [choose your board](#choose-your-board-in-the-small-window) in the small window that opens.

> **📷 Seen on an original board.** A photo shows the USB cable in the ESP32 on its tray, with the front half beside the open case.

### Choose your board in the small window

The browser opens a small window at the top left and asks which port to use. **Click the line that says USB, then Connect.**

| On a Mac | On Windows |
|---|---|
| ![Drawing of the window on a Mac, with the line USB Serial (cu.usbserial-10)](images/chrome-port-window-mac.png) | ![Drawing of the window on Windows, with the line USB Serial (COM3)](images/chrome-port-window-windows.png) |

These are drawings, so the window can look a little different. The name depends on your computer and on the USB chip of your board. For example, it can also say "CP2102 USB to UART Bridge Controller".

- **A wrong pick does no harm.** The page looks first and writes nothing until you say so. Click **Start over** and pick again.
- **More than one line?** Unplug the board and watch the list. The line that goes away is your board. Plug it back in and pick that line.
- **Nothing in the list?** Try another USB cable, because some only charge. On Windows, you may need a driver, as described below. Still nothing: click **Cancel**, then **Show every port**.
- **The driver on Windows:** Windows often installs the driver by itself. If it does not, install the one for the USB chip on your board, then plug it in again. The set in the parts list has a CH340 chip: [driver from its maker](https://www.wch-ic.com/downloads/CH341SER_EXE.html).

## 5. Set it up

**Finish all of this before you close the case.** Some later changes, such as [a new Wi-Fi](#in-an-account-use-the-app), can mean opening it again.

1. Let the page install the software. If it then offers to **test the button and the clock**, do it now, while the case is open. You can skip it.
2. **Sign in** with your email and the 6-digit code you get. This makes a free account if you have none. Your board joins it by itself, and then works with the app.

   **You do not want an account?** Press **Set up without an account** and go on with [these steps](#set-up-without-an-account).
3. **Choose your home Wi-Fi.** The ESP32 sees only **2.4 GHz** networks. Wi-Fi with a sign-in page, as in hotels and many offices, does not work.
4. **Name your habit.** The page starts with the name "Main habit" and a [goal](#good-to-know) of 3 days a week, and you can change both.
5. **Open the app** with the same email. Use [the iPhone app](https://apps.apple.com/us/app/addone-habit-board/id6762540115), or [the same app in a browser](https://app.justadd.one) on Android or a computer. Your board is there.

   Once the software is on the board, the iPhone app (version 2.0.1 or newer) can also do steps 2 to 4, over the board's own Wi-Fi: choose **Add a board** in Profile, or from app version 2.5.0 on in Settings. That was tried once, so the page is the surer way.
6. **Unplug USB.** Then go on with [First power-on](#first-power-on).

### Set up without an account

The board also works alone, with no account and no server of ours. You then get a simple page on the board itself instead of the app. You can [add it to an account later](#if-you-ever-need-usb-again), and your days stay.

1. **Name your habit**, as above. A board without a saved habit cannot be updated later with the case closed.
2. **Choose your home Wi-Fi, or press "Use it without Wi-Fi".** With Wi-Fi, you can see the board from any phone or computer at home, add a day you forgot, and the clock sets itself. The board asks the internet only for the time. You can also add or change the Wi-Fi [later](#add-or-change-the-home-wi-fi), with the case closed.
3. **Connect your phone.** If you chose a Wi-Fi, the last screen shows a QR code. Scan it with a phone that is on the same Wi-Fi. The board's page opens, already connected. Add it to your home screen or bookmarks. The screen also shows the board's two addresses, a name such as `http://addone-1a2b.local` and one with numbers. Write both down. Without Wi-Fi there is no code.
4. **Unplug USB.** Then go on with [First power-on](#first-power-on).

**If our website is gone, or you want to work without internet:** download the file named `AddOne-<version>-offline.zip` from the [release page](../../../releases) once and unpack it. Open `addone-setup.html` from the unpacked folder in Chrome or Edge. It sets up a board without an account, from your own computer. Keep a copy of the zip if you want to be sure you can always set up your board. This way has not been tried on a real board yet.

### First power-on

USB is out. The case is still open, with the front half beside it.

1. Check that every unused wire of the panel is covered. With nothing plugged in, use the multimeter to check that 5V and GND are **not** connected to each other.
2. Take the socket's wires out of the lever connectors and hold them apart. Turn the dial to **DC volts**. Plug in the supply and check that you read 4.75 to 5.25 V, with + on the wire you marked, which goes into connector **A**. Unplug.
3. Let the supply feed the panel:
   1. Put the socket's wires back and pull them gently. **Check them again:** the one marked **+** is in **A** with wire 3, the other one is in **B** with wire 4. Then turn the dial to the sound symbol: **A** must beep with the panel's 5V dot, and **B** with its GND dot. The wrong way round can burn the panel.
   2. The plugs of wires 5, 6 and 7 are still off the expansion board. Tape each one to the table on its own, a hand's width apart, so they cannot touch each other or anything made of metal.
   3. Turn the dial to **DC volts**. Plug in, and unplug at once if anything gets hot or smells. Measure on the back of the panel, where the middle pair is soldered on: red tip on the **5V** dot, black tip on the **GND** dot. No tip may touch two dots. It must read 4.75 to 5.25 V, without a minus. Unplug.
4. Connect the last three wires, still unplugged:
   1. Plug the middle pair's 5V (wire 6) onto the 5V pin you marked, and its GND (wire 7) onto the GND pin beside it.
   2. **Check both plugs before you turn the power on.** Colours differ between panels, and the wrong way round destroys the ESP32. The supply is out of the wall, and the dial is back on the sound symbol:
      - The panel's 5V dot beeps with the ESP32's **VIN**, and stays silent with **3V3** and **GND**.
      - The panel's GND dot beeps with the ESP32's **GND**.

      If not, a plug is on the wrong pin, or wires 6 and 7 are swapped. Find out which before you go on.
   3. Plug wire 5 onto **D5**, row **S**.
5. Check that the battery is in the clock, and plug the supply in. The lights may stay dark, because you have no days yet.

   **From firmware 2.2.3 on, a start animation plays first**, for about 6 seconds after the four start lights. White lights come on one by one until all 168 shine together, then they fly into the logo. A light that stays dark, or that isn't white, has a problem. If the logo at the end is broken up, mirrored or upside down, check the panel's direction. A press ends it and marks no day. It plays each time you plug the board in, until its first day is marked.
6. **An orange exclamation mark?** Setup has already set the clock, so it should not show. If it does, check that it stands upright, with a small amber sign to its right. If it is upside down, broken up, or the sign is on the left, unplug and check the panel's direction and wires. If it looks right, unplug and check the clock's wires and battery. Then plug in again. If it stays, [set the clock](#change-the-habit-or-set-the-clock), or check the Wi-Fi if the board is in an account.
7. Press the button once. Today's light should turn on. In Goal mode it is in the **left column**, in the row of the weekday, with Monday at the top. Anywhere else, unplug and check the panel's direction.
8. Unplug, wait a minute and plug in again. The light should still be there, with no exclamation mark. If the mark is back, check the clock's battery and wires. Then **press the button once more**, so the light goes out. Your test press would count as a real day.
9. Stay with it for an hour. Check the supply, the lever connectors and the panel's wires after ten minutes and again after an hour, best with a thermometer. They should stay under 50 °C. Over 60 °C, or if you smell anything, unplug it and look for the loose or hot connection. Do not use the board until you have found and fixed it.

   This is only a first check, because a new board lights just a few squares.

   > **⚠ Not tested yet: a full board in a closed case.** Nobody has measured the heat in a closed case yet, and a board gets warmer with every light. **Until yours has been full once, after about 21 weeks, and has stayed cool, use it only while someone is at home and awake, on a hard surface, away from curtains, paper and bedding.** Unplug it at night and when you leave. Feel the case, the socket and the supply after one hour, and again each time many more lights are on. If any of them is too hot to keep your hand on, or smells, unplug it and do not use it again until you have found out why.

When all of this works, unplug and [close it](#close-it).

### Close it

Do this only when everything works.

1. **Check again, unplugged.** The supply is out of the wall. Use the multimeter to check that 5V and GND are not connected to each other.
2. **Put the halves together.** Lower the grid into the case from the front, with the tabs in their eight pockets. Check that no wire is trapped.

   ![The front half goes into the case](images/step-4-insert.jpg)

3. **Screws.** Put the four M3 x 50 screws in from the back and tighten them a little at a time. Stop when they are snug.

   **Take your time here.** In the build we filmed, these four took about nine minutes. Each screw crosses 40 mm of open space before it meets its hole, and the hole is as narrow as the screw. This should help. **📐 Worked out in the 3D model:**
   - Lay the case on its face, so the screws hang straight down. Put something soft and flat, about 5 mm thick, under the grid. Otherwise the front half sinks toward the table, and the screws do not reach the nuts.
   - Start all four before you tighten one. Turn gently and feel for the hole.
   - It turns stiffly in the plastic just before the nut. If it stops hard or goes in crooked, take it out and start again.

   ![Four screws go in from the back](images/step-5-screws.jpg)

4. **Front.** Glue it last, once everything works. First set it in the frame without glue, to check that it fits.
    - **Acrylic:** peel the film off both sides first, also off the back. After gluing you cannot reach it.
    - **Printed:** the smooth, closed side faces you, and the open squares face the lights. It needs the [grid without squares](#which-light-grid) behind it. It is as thick as the acrylic and goes in the same way.

    ![The dark front goes in last](images/step-7-front.jpg)

    **Glue it to the light grid, not to the case.** Then the front and the grid stay one piece, and the four screws are all that holds the board shut. The front is wider than the grid, so with glue on the case the board does not open until you cut that glue.

    Lay the board on its back. At the left and the right end, the grid has a dark strip about 13 mm wide without lights. Put three dots of clear neutral-cure silicone, about 2 mm wide, along the middle of each strip. **Keep them at least 4 mm away from the gap around the grid and from the lights.** Lower the front in, press lightly and leave it lying for a day.

    Do not use super glue, which can leave a white haze on acrylic. On another front or filament, try a dot on a spare piece first.

    ![Side view of the front at the left or right end: the glue goes between the front and the light grid, not on the case](images/front-section.png)

    > **📐 Worked out in the 3D model.** The model has no clips or screws for the front. In the build we filmed, plastic glue went on the same two strips of the grid. Silicone is our choice, because it can be cut later: makers of sealants [advise neutral silicone for acrylic](https://www.denbraven.com/documents/170/TB122013-021_PMMA__PC_GB.pdf).

5. **Feet.** Stick the rubber feet into the four shallow squares underneath.

    ![Rubber feet in the four squares](images/step-6-feet.jpg)

![The finished board](images/step-8-done.jpg)

## 6. Use it

**Start your first day.** Plug it in **without touching the button**, because [holding it then can clear your days](#do-not-hold-the-button-while-you-plug-it-in).

1. If today's light is still on from testing, press the button once, so it goes out. A press can only undo today. **If a light from an earlier test day is on**, tap that day in the app's **History**, or on [the board's page at home](#at-home-on-the-boards-page) if it has no account. Without home Wi-Fi, [start over](#start-over-with-a-new-habit) instead, and skip the next step.
2. **In an account:** choose **Start new habit** in the app's board settings, so the weeks you spent building do not count as missed. **Without an account:** save your habit once more, on [the board's page at home](#at-home-on-the-boards-page) or, without home Wi-Fi, on [the board's own Wi-Fi](#change-the-habit-or-set-the-clock). As long as no day is lit, your habit then starts today, and the weeks you spent building do not count as missed. It also sets the clock.

That is it. Press the button after your habit today, and enjoy it.

You can [change the habit and the settings](#change-settings-or-update) without a cable. Everything below is extra: read it when you need it.

## Change settings or update

### In an account: use the app

Open [the iPhone app](https://apps.apple.com/us/app/addone-habit-board/id6762540115) or [the same app in a browser](https://app.justadd.one). There you change the habit, the goal, the colours and the brightness, and add a day you forgot. **The rest of this section, up to the button, is for boards without an account.** A board in an account has no page of its own at home and takes no changes on its own Wi-Fi.

- **New router or Wi-Fi password:** the sure way is [USB](#if-you-ever-need-usb-again), which means opening the case. The iPhone app may save you that: open the board's settings, choose **Wi‑Fi and recovery** and follow the steps. You hold the button for 5 seconds on the way. Until then the board keeps counting.
- **No internet, or our server is gone:** the days are on the board, so the button and the lights keep working. Only the app cannot reach it.
- **Updates:** a board in an account can get our updates over the internet. Firmware you changed yourself goes on over [USB](#if-you-ever-need-usb-again). Put `-mine` in its version, such as `2.4.1-mine.1`, and the board refuses our updates.
- **Leave the account:** choose **Reset and remove this board** in the board's settings while the board is online. **This clears your days on the board.** The board then opens its own Wi-Fi, and you can [save a habit there](#change-the-habit-or-set-the-clock) without an account.

> **⚠ Not tested yet.** Most of these points are read from the software. Some were tried on original boards. [What was tried](../firmware/TESTED.md).

### Without an account: two ways

You can do all of this from a phone or computer, with the case closed.

| | At home, on the board's page | On the board's own Wi-Fi |
|---|---|---|
| Works | If the board is on your home Wi-Fi | Always. Hold the button for 5 seconds |
| See the board, and add or remove a day | Yes | No |
| Change the habit or the goal | Yes | Yes |
| Change brightness and colours | Yes | No |
| Set the clock | Happens by itself | Yes |
| Change the home Wi-Fi | No | Yes |
| Update the firmware | No | Yes |

> **What was tried.** On a real board, joining the home Wi-Fi, opening the board's page there on a phone and a laptop, changing the habit and updating the firmware over the board's own Wi-Fi all worked. **The page that opens by itself has only run on a simulated board.** If it does not open, type its address.

### At home, on the board's page

1. With your phone or computer on the same Wi-Fi as the board, open your bookmark or the board's address, such as `http://addone-1a2b.local`.
2. The phone that scanned the QR code during setup is already connected. On every other phone or computer, press **Show the code** the first time. The board's lights show 5 digits. Type them on the page within 2 minutes. This browser then stays connected.
3. Tap a day to add or remove it, up to 168 days back. Under **Habit** and **Lights** you can change the rest.

**The address does not open?** Some Android phones cannot open names that end in `.local`. Use the board's address with numbers instead. To see it, open the page on [the board's own Wi-Fi](#change-the-habit-or-set-the-clock). The numbers can change when your router restarts.

**Who can use it:** only someone who scanned the QR code during setup or can see the code on the lights. The page is not encrypted, so a skilled person on your home Wi-Fi could still change your days, habit and lights. They cannot change the firmware.

### Change the habit or set the clock

1. Hold the button for 5 seconds, until a blue light shows in the middle. Turquoise lights in the four corners are normal too.
2. Join the open Wi-Fi whose name starts with `AddOne-`. If your phone says there is no internet, stay connected.
3. The board's page should open by itself. If it does not, open `http://192.168.4.1` in the browser.
4. Change the habit, the goal or the time a new day starts. Change nothing if you only want to set the clock and time zone, which come from your phone.
5. Press **Save to the board**. The Wi-Fi closes, and your days stay.

To leave without saving, hold the button for 5 seconds again, or leave the Wi-Fi and wait 5 minutes. Holding does not work while a firmware file waits for its button press. The board drops the file after 3 minutes, and then you can hold again.

**While this Wi-Fi is open, someone nearby could change your habit or clock.** They cannot install firmware unless someone presses the button on the board.

### Add or change the home Wi-Fi

Do this too when you have a new router or a new password. Until then the board keeps counting, and only its page at home stops opening.

1. Hold the button for 5 seconds, join the board's Wi-Fi and open its page, as above.
2. Go to **Home Wi-Fi**, and write down the board's address that starts with `http://addone-`.
3. Choose your Wi-Fi, type its password and press **Join**. You do not have to forget the old one first.
4. The page and the board's lights show the same code. Confirm it on the page, and press the button when the page asks for it.
5. Go back to your home Wi-Fi and open the address.

If the password was wrong, your habit and days are not touched. Join the board's own Wi-Fi again and open its page: it says what went wrong. If that Wi-Fi is gone, hold the button for 5 seconds first.

### Update the firmware

1. Download `firmware.bin` from the [release page](../../../releases) **first**, because the board's Wi-Fi has no internet. Do not use files from anywhere else; the board cannot tell who made them.
2. Do steps 1 and 2 of [Change the habit or set the clock](#change-the-habit-or-set-the-clock).
3. Open `http://192.168.4.1` in Safari or Chrome, even if the page opened by itself. The small window that opens by itself may not let you choose a file. Under **Update the firmware**, choose the file and press **Send to the board**.
4. The page and the board's lights each show a 5-digit code. If they match, press the button once, within 3 minutes. If they differ, do not press it.
5. Leave the power on for a minute. If the new version does not run, the old one comes back.

### Do not hold the button while you plug it in

This is for every board, with or without an account.

Holding the button on a running board only opens or closes its Wi-Fi. **Holding it while the power comes on can clear your days, and they cannot be brought back.** What happens depends on when you let go:

| You let go after | What happens |
|---|---|
| 5 to 10 seconds | The board opens its Wi-Fi, as in [change the habit](#change-the-habit-or-set-the-clock). Your days stay. |
| 10 to 15 seconds | **Your habit, all your days, your settings, the home Wi-Fi and the connected phones are cleared.** |
| 15 to 45 seconds | The board waits about 10 seconds. If you press again and hold for 3 seconds, it erases everything it has stored. **If you do nothing, your habit, days and settings are still cleared.** |

If you are already holding it, let go before 10 seconds.

**In an account**, days the app already had are also saved on our server. The cleared board still belongs to your account. To connect it again, open the case and use the setup page over [USB](#if-you-ever-need-usb-again), with the same email. Then it gets those days back. The iPhone app cannot do this.

### Start over with a new habit

**In an account**, choose **Start new habit** in the app's board settings instead. These steps are for a board without one, or a board that somebody gave you.

This **clears your habit, all your days, your settings, the home Wi-Fi and the connected phones for good**. The software and the clock's time stay. You can do it with the case closed.

1. Unplug the board.
2. Hold the button, and plug the board in while you hold it.
3. Count to 12 and let go. It must be between 10 and 15 seconds.
4. The board opens its Wi-Fi by itself. Join it and save your new habit on its page. If the page does not open by itself, open `http://192.168.4.1`. It starts with "Main habit" and a goal of 3 days a week again. From firmware 2.2.3 on, a cleared board plays the start animation each time you plug it in, until a day is marked.

This worked on a real board. The other rows of the table above are read from the software.

### If you ever need USB again

Only do this if the steps above do not work, or if a board in an account needs a new Wi-Fi, was cleared, or gets firmware you changed. You also need it to add a board to an account later. It means opening the board.

1. Unplug the main supply from the wall. **Never connect USB to the ESP32 while it is plugged in.**
2. Take out the four screws at the back and lift the front half out. Mind the wires to the button and the power socket.

   - **Is the front glued to the light grid?** Both come out together. The front sits a little deeper than the case, so there is no edge to hold. A suction cup on the front should help. Pull slowly.
   - **Is it glued to the case?** This guide said so until 26 December 2026. Cut the dots around the edge with a thin blade first, cutting away from your hand, and take the front off.

   > **⚠ Not tested yet.** We have not tried to open a board after its front was glued on.
3. **Leave all plugs on the expansion board.** The original boards are connected this way too.
4. Plug the USB cable into the ESP32. Open [the setup page](https://app.justadd.one/setup/) in Chrome or Edge, choose the app or no account, [choose your board](#choose-your-board-in-the-small-window) and follow the page. Do not choose to erase the board if you want to keep your days.
5. Unplug USB first. Check that no plug came loose, [close the board](#close-it), and then plug in the 5 V supply.

The lights now get their power over USB. That is fine for setup and updates. **Don't run a finished board from a computer's USB port at full brightness.** The lights could then need about 0.9 A (calculated, not measured), more than many USB ports promise.

**If the board keeps restarting, or the computer warns about USB power:** unplug USB, and take the panel's three plugs (**5V**, **GND** and **GPIO 5**) off. Do not let them touch anything. When you are done, unplug USB, put all three back on the same pins and repeat the [check of the 5V and GND plugs](#first-power-on) in step 4.

## If something is wrong

<!-- help: written by hardware/help/write.mjs -->

**Hot, a smell or smoke? Stop here first.** Take the supply out of the wall, or USB out of the computer. Pull at that end, and don't touch the hot part. **If something burns, get away from it and call the fire service.** Don't plug it in again to see if it is still there. Then go to [Something is hot, smells, smokes or whistles](FIX.md#something-is-hot-smells-smokes-or-whistles).

**Start with this ten-second test.** **This is for a board that has been through [First power-on](#first-power-on).** If you haven't done the checks there, do them first. Unplug the board, wait a few seconds and plug it in again, **with your hands off the button**. Watch the middle of the lights. Every start shows four lights for about a second, one after the other:

<img src="images/lights/start.svg" width="466" alt="Four lights in the middle, like a small tick: pink, mint, lime and, higher up on the right, orange">

- **They look like this:** the supply, the ESP32, its software, the data wire and the direction of the panel are all fine. From firmware 2.2.3 on, a board without a marked day shows white lights and the logo for about 6 seconds after them. That is normal. If it is dark afterwards, the board only has nothing to show yet.
- **Nothing lights up:** go to [The lights stay dark](FIX.md#the-lights-stay-dark).
- **Your days show, but some or all of the four are missing:** go to [Some lights stay dark](FIX.md#some-lights-stay-dark).
- **They are in another place, order or colour:** go to [The picture is upside down, mirrored or scattered](FIX.md#the-picture-is-upside-down-mirrored-or-scattered) or [The colours or the brightness are wrong](FIX.md#the-colours-or-the-brightness-are-wrong).
- **They come back again and again:** go to [The board keeps restarting](FIX.md#the-board-keeps-restarting).
- **A blue or red tick comes first:** unplug now, and go to [A blue or red tick, or a red frame](FIX.md#a-blue-or-red-tick-or-a-red-frame).

**What do you see?** Each one leads to its likely causes, a safe check and the fix, in [FIX.md](FIX.md). The same is on [the website](https://justadd.one/fix/), which is easier on a phone.

- **The lights:** [The lights stay dark](FIX.md#the-lights-stay-dark) · [The picture is upside down, mirrored or scattered](FIX.md#the-picture-is-upside-down-mirrored-or-scattered) · [The colours or the brightness are wrong](FIX.md#the-colours-or-the-brightness-are-wrong) · [Some lights stay dark](FIX.md#some-lights-stay-dark) · [The lights flicker](FIX.md#the-lights-flicker) · [The board keeps restarting](FIX.md#the-board-keeps-restarting) · [An orange exclamation mark](FIX.md#an-orange-exclamation-mark) · [Numbers, or blue, green or red lights in the middle](FIX.md#numbers-or-blue-green-or-red-lights-in-the-middle)
- **The button:** [The button does nothing](FIX.md#the-button-does-nothing) · [Pressing the button restarts the board](FIX.md#pressing-the-button-restarts-the-board) · [A blue or red tick, or a red frame](FIX.md#a-blue-or-red-tick-or-a-red-frame)
- **The computer and the setup page:** [The computer doesn't find the board](FIX.md#the-computer-doesnt-find-the-board) · [The setup page stops with a message](FIX.md#the-setup-page-stops-with-a-message)
- **Wi-Fi, the app and the board's page:** [The board can't get on my Wi-Fi, or I have a new router](FIX.md#the-board-cant-get-on-my-wi-fi-or-i-have-a-new-router) · [The board isn't in the app, or it says Offline](FIX.md#the-board-isnt-in-the-app-or-it-says-offline) · [The board's own page doesn't open](FIX.md#the-boards-own-page-doesnt-open) · [My days are gone](FIX.md#my-days-are-gone) · [An update doesn't stay on the board](FIX.md#an-update-doesnt-stay-on-the-board) · [The wrong day or time](FIX.md#the-wrong-day-or-time)
- **While you build:** [A check with the multimeter is wrong](FIX.md#a-check-with-the-multimeter-is-wrong) · [The parts don't fit together, or come apart](FIX.md#the-parts-dont-fit-together-or-come-apart) · [Something is hot, smells, smokes or whistles](FIX.md#something-is-hot-smells-smokes-or-whistles)

<!-- /help -->

### If the lights flicker

You do not need any of this for the normal build. First check that wires 2, 4 and 7 (GND) are firm, and that the data wire (5) is short and has a good plug. If the lights still flicker or show wrong colours, try these one at a time, in this order. **Unplug the power first.**

**1. A resistor, 330 ohm.** Solder it into the data wire (5), close to the panel's DIN, and cover it with heat-shrink. It can go either way round.

**2. A capacitor, 470 to 1000 µF, 10 V or 16 V, electrolytic.** It goes between 5V and GND at the panel's DIN end. **The long leg goes to 5V. The side with the stripe goes to GND. The wrong way round, it can burst.** The 2-way lever connectors are full, so replace both with 3-way ones (WAGO 221-413): one leg goes into A, the other into B. Keep the legs short and cover them, so they cannot touch. With a USB-C power supply use 100 µF at most.

**3. A level shifter.** It has its own 330 ohm resistor, so take out the one from step 1. The ESP32 sends its light signal at 3.3 V, and some 5 V panels do not always understand it. This chip lifts the signal to 5 V.

![Level shifter connections](images/level-shifter.png)

You need a [74AHCT125](https://www.digikey.com.au/en/products/detail/texas-instruments/SN74AHCT125N/375798) chip (**not** 74AHC125 or 74HC125), a 330 ohm resistor, a 0.1 µF ceramic capacitor and a small solder board. Split the panel's middle pair with two 3-way lever connectors (221-413), one for 5V and one for GND. Each joins the panel's wire, the wire to the expansion board and the wire to the chip. Cover the solder side with tape so it cannot touch anything.

## Good to know

You choose one of two ways to show your days, in the setup page, the app or the board's pages:

- **Goal:** a new board starts this way, with 3 days a week. You aim for a number of days a week. Each week has its own column, from Monday at the top. The light at the bottom is green when you reached the goal that week, and red-orange when a finished week missed it. Your first week counts only if enough days are left in it to reach the goal.
- **Simple:** one light per day, eight days in a column, and no goal.

| What if... | |
|---|---|
| I press twice on the same day? | The second press takes the light away again. Press once more to put it back. |
| I forgot to press yesterday? | In the app, add it under **History**. Without an account, but with home Wi-Fi, [tap the day on the board's page](#at-home-on-the-boards-page). You cannot add a day before the board's first day. Without home Wi-Fi, you cannot add a past day. |
| I have no Wi-Fi, or I skip it? | [Set it up without an account](#set-up-without-an-account). It counts your days all the same. |
| My Wi-Fi works, but the internet is down? | The board keeps counting, and the app catches up later. If the orange mark shows on a board without an account, save your habit on its page to set the time. |
| I lost a phone, or a guest was connected? | Without an account: on the page at home, open **This board** and press **Disconnect the other browsers**. |
| I give the board away? | Clear it first, because the board stores your Wi-Fi password. In an account, choose **Reset and remove this board** in the app's board settings while the board is online. Without one, [start over](#start-over-with-a-new-habit). |
| Somebody gave me a board, and it is still in their account? | Ask them to remove it in the app. This also works when the board is offline, but then it is not cleared. So [clear it yourself](#start-over-with-a-new-habit) with the 12-second hold. After that you can use it without an account, or add it to yours over [USB](#if-you-ever-need-usb-again). **The hold alone does not take it out of their account.** If you cannot reach them, connect USB and choose **Start fresh** on the setup page. That erases everything and makes it a new board. It worked once on a real board. The way with the hold is read from the software. |
| Does it send my days anywhere? | **In an account, yes:** to our server, so the app can show them. You choose whether everyone who is signed in to AddOne can see your board: the setup page and the app from version 2.5.0 on ask at the end of setup. In older app versions your first board is shown from the start. The setup then says so and shows or asks for your name. Leave the name empty, and the board stays hidden ([privacy policy](https://justadd.one/privacy)). **Without an account, no.** With home Wi-Fi it then asks public time servers for the time, and nothing else. Without Wi-Fi it never goes online. |
| I go to bed after midnight? | Set **A new day starts at** to a later time, such as 03:00. A press at 1:00 then still counts for the evening before. |
| I hold the button while plugging in? | Don't: it can [clear all your days](#do-not-hold-the-button-while-you-plug-it-in). |
| The power goes out? | Your days stay. The clock should keep running on its battery, so the board knows the date when the power is back. A real board came back with the right time after about ten seconds without power, and another came back after more than a minute. **We have no test of hours or days without power.** If the orange mark shows, it goes away by itself on home Wi-Fi. Without Wi-Fi, [set the clock](#change-the-habit-or-set-the-clock). |
| The orange mark shows and the button does nothing? | The board does not know the date. [Set the clock](#change-the-habit-or-set-the-clock). Your days are still there. |
| The clock loses its time, for example because its battery is empty? | If it is 4 or more days behind the last day the board knows, the board shows the orange mark and ignores the button. Change the battery if needed, then [set the clock](#change-the-habit-or-set-the-clock). Your days stay. |
| I want to start over? | In the app, choose **Start new habit**. Without an account, [clear the board](#start-over-with-a-new-habit). |
| The clock gets a little off? | With home Wi-Fi it corrects itself. Without, a minute or two a year is normal. Save once from your phone and it is right again. |
| Summer time starts or ends? | The board changes by itself. |
| I move to another time zone? | Change it in the app. Without an account, save once from a phone that is already on the new time. The time zone does not change by itself, also with Wi-Fi. |
| All lights are full? | In Goal mode, the oldest of the 21 weeks goes dark when a new week starts. In Simple mode, the oldest column of eight days goes dark after 168 days, and a new one starts. |
| When does a week start in Goal mode? | On Monday. |

## What nobody has tested yet

**At least two boards have been printed from the Bambu Studio project and built, and they work.** [The video](https://youtu.be/kxAKPPrTUHc) shows one of the builds, from December 2026. Nobody has built one with this guide from start to finish. Expect to file, drill or reprint something.

**What the filmed board shows, and what it does not**

- It used the case to drill (plate 1), the tray (plate 3), the clips (plate 4) and the light grid with a sensor window (plate 6), without a sensor. The front was acrylic.
- The button, the socket, the panel, the two circuit boards and the acrylic front went in, and one press lights one square.
- **The four back screws were hard to get in.** [Tips for them](#close-it).
- Its grid looks like the one from before the correction of 24 December 2026, with the 34 channels closed. So we do not know of a print of the corrected grid or of the wider clips.
- Its wires were joined with crimp connectors, and nothing was measured with a multimeter. **Please don't copy that: follow the wiring steps and measure.** Nobody measured how warm it gets.

**What changed in the model since an earlier version**

- The button has a hole through a 10.4 mm wall (case A) or a closed wall to drill (case B). Before, it was a pocket.
- The window for the light sensor is closed.
- The screw posts are rounder, and longer on the light grid.
- The wire clips are new. Their foot was made a little wider on 24 December 2026, so they hold tighter in the tray.
- Two shallow recesses on the outside, at the back and on one side, are filled.
- The 34 channels along the long edges of the light grid are open, as in the earlier version. They were closed by mistake in our files up to 25 December 2026.

The outside size, the front opening, the 168 light squares, the four case screws and the tabs that hold the tray are the same. We compared two versions of the model, and do not know which version each board in the photos was printed from.

This list is about the parts and the build. The software has [its own list](../firmware/TESTED.md). It ran on several original boards.

**Checked on a computer**

- All parts fit together in the 3D model, with no part inside another.
- All six plates slice without errors for a Bambu Lab P1S.
- The signal pins in this guide are the ones in the software.
- The path of the power is the one in the original boards.

**Not printed, as far as we know**

- The light grid without a sensor window (plate 5), and the corrected channels.
- Case A, with the open button hole (plate 2).
- The wire clips with the wider foot. Clips that print standing up may crack where the arm starts.
- The printed front with its own squares, and its test strip.
- The module plate.

**Not measured**

- **How warm a full board gets in the closed case.** Read [the warning](#first-power-on) before you leave it on.
- How much current the lights and the ESP32 really use. The figures here are calculated.
- If the original button's nut gets a good grip. Its seller says panels up to 8 mm, and the wall is 10.4 mm.
- How well the small board screws hold in the plastic.

**Not tried by anyone**

- Opening the published Fusion file. If it fails, use the STEP file.
- Changing the Wi-Fi or leaving an account with a board someone built. The iPhone app added one original board that was erased and set up as new, not one built from this guide.
- Building a board from this guide, from start to end. That includes the lever connectors, the button's wires under its screws, the power socket and the steps for cutting the panel.
- Printing the case, tray and clips in PETG with these files. The light grid has been printed in PETG.
- Holding the front with silicone, and opening a board glued that way.
- A light sensor in the board.
- Changing a past day on the board's page, on a real board.
- The snap-in button in case B, the other buttons, the clock from the two-pack and the power supplies in the list.
- Any size other than 21 x 8.

**Did you try one of these?** Please tell us in [Discussions](../../../discussions), also if it failed. A photo helps the next person.

## Change the design

The model is parametric: change one number, and the parts that depend on it follow. You can use another button, socket or ESP32, or make a bigger board.

- **[Change the model](CHANGE-THE-MODEL.md)** explains the common changes, what depends on what, and what to measure afterwards. It also has tips for working with Claude, Codex or another AI tool.
- [PARAMETERS.md](PARAMETERS.md) lists all 124 parameters.
- [cad/addone.step](cad/addone.step) is the safe choice for now. It opens in Fusion, FreeCAD, Onshape and others, but has no parameters.
- [cad/addone-fusion.f3d](cad/addone-fusion.f3d) is the Fusion design with the parameters. We edited the file before publishing, and **nobody has opened it since**.
- [source/build_print_files.py](source/build_print_files.py) turns a changed STEP file back into print files. The Bambu Studio project does not change with it. Replace the parts there by hand.
- **The wire clips to print are newer than the model.** The Fusion and STEP files still have the first clip, with a slimmer foot that sits looser. [CHANGE-THE-MODEL.md](CHANGE-THE-MODEL.md#the-wire-clips-are-newer-than-the-model) has the numbers.

If you improve something or find a mistake here, please tell us in [Discussions](../../../discussions).

---

3D model and build guide: AddOne by Kivraen, [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). It is free for personal use. You may build it, share it and change it if you credit AddOne by Kivraen and share your version under the same licence. You may not sell the files, the printed parts or finished boards made from them.
