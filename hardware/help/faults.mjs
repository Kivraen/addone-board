// What can go wrong with a board, by what a person sees. This is the only place where these words are written:
//
//   node hardware/help/write.mjs
//
// puts them into hardware/FIX.md, into hardware/README.md ("If something is wrong"), and into the website where it is part of the checkout.
//
// A symptom has a title, the pictures to compare with (lights.mjs), and its causes, the most likely one first:
//   cause    what is wrong
//   check    how to tell, without power unless it says otherwise
//   fix      what to do. Leave it out when nothing is wrong
//   proof    how we know: seen (on a real board), simulated (the real software on a simulated board), software (read in the
//            code), source (somebody else's page, in `source`), or worked out (from the wiring, not seen yet)
// **Bold** and [links](place) work in every text. The places are in LINKS: an address, or [heading in README.md, page on the website].

const guide = (heading, page) => [`#${heading}`, page ?? `{{book}}#${heading}`];
export const LINKS = {
  wires: guide("connect-the-wires", "/build/#wires"),
  meter: guide("how-to-use-a-multimeter"),
  tips: guide("where-to-put-the-tips"),
  all: guide("check-everything-before-the-first-power"),
  power: guide("first-power-on", "/build/#power"),
  steady: guide("if-the-lights-flicker"),
  pins: guide("prepare-the-wires"),
  supply: guide("the-power-supply"),
  joints: guide("joining-the-wires"),
  cut: guide("cut-the-panel-first", "/build/#step-1"),
  panel: guide("put-the-parts-together", "/build/#light"),
  grid: guide("which-light-grid"),
  nuts: guide("the-nuts-go-in-during-the-print"),
  close: guide("close-it"),
  button: guide("the-button"),
  port: guide("choose-your-board-in-the-small-window", "/build/#pick"),
  usb: guide("if-you-ever-need-usb-again"),
  clock: guide("change-the-habit-or-set-the-clock"),
  wifi: guide("add-or-change-the-home-wi-fi"),
  home: guide("at-home-on-the-boards-page"),
  app: guide("in-an-account-use-the-app"),
  hold: guide("do-not-hold-the-button-while-you-plug-it-in"),
  own: ["../firmware/README.md", "{{firmware}}"],
  given: ["#good-to-know", "/start/"],
  setup: ["https://app.justadd.one/setup/", "{{setup}}"],
  discussions: ["../../../discussions", "{{discussions}}"],
  releases: ["../../../releases", "{{releases}}"],
  ch340: "https://www.wch-ic.com/downloads/CH341SER_EXE.html",
};
// Other symptoms: [words](see:id).

export const STOP = {
  title: "Hot, a smell or smoke? Stop here first",
  text: "Take the supply out of the wall, or USB out of the computer. Pull at that end, and don't touch the hot part. **If something burns, get away from it and call the fire service.** Don't plug it in again to see if it is still there. Then go to [Something is hot, smells, smokes or whistles](see:hot).",
};

export const RULES = {
  title: "Before you touch a wire",
  points: [
    "**Both are out:** the 5 V supply is out of the wall **and** USB is out of the computer. Never have both connected.",
    "**Measure instead of trying.** 5 V on the wrong pin destroys the ESP32 at once. Every check here is done without power, unless it says otherwise. [How to use a multimeter](meter).",
    "**Is the case closed?** The four screws at the back come out, and the front half should come out, together with the dark front. If the dark front is glued to the case, as this guide said until 26 December 2026, that glue has to be cut first. We have not tried to open a board after its front was glued on. [How to open it](usb).",
    "**Change one thing at a time**, and check the plug or wire you moved before the power comes back.",
  ],
};

export const WORDS = {
  title: "The words and letters",
  points: [
    "**Wires 1 to 13 and connectors A to E** are in [the wiring table](wires). The supply comes in through wires 1 and 2 and connectors **A** (5V) and **B** (GND). **C** (5V) and **D** (GND) carry the power on from the panel to the ESP32, and **E** carries the data.",
    "**ESP32:** the small computer. It sits on the **expansion board**, the bigger board with all the pins.",
    "**S, V, G:** the three rows of pins on the expansion board: signal, 3.3 V and ground (GND). **D5** is the same pin as GPIO 5.",
    "**DIN and DOUT:** the names beside the solder dots on the back of the panel. Data goes in at DIN.",
    "**C, NO, NC:** the button's contacts. C and NO are joined only while you press, C and NC only while you don't. No letters on yours? The multimeter tells you.",
    "**Beep:** a steady beep of the multimeter, which means that two points are joined. A short chirp that stops at once doesn't count.",
  ],
};

export const TEST = {
  title: "Start with this ten-second test",
  text: "**This is for a board that has been through [First power-on](power).** If you haven't done the checks there, do them first. Unplug the board, wait a few seconds and plug it in again, **with your hands off the button**. Watch the middle of the lights. Every start shows four lights for about a second, one after the other:",
  picture: "start",
  points: [
    "**They look like this:** the supply, the ESP32, its software, the data wire and the direction of the panel are all fine. From firmware 2.2.3 on, a board without a marked day shows white lights and the logo for about 6 seconds after them. That is normal. If it is dark afterwards, the board only has nothing to show yet.",
    "**Nothing lights up:** go to [The lights stay dark](see:dark).",
    "**Your days show, but some or all of the four are missing:** go to [Some lights stay dark](see:part).",
    "**They are in another place, order or colour:** go to [The picture is upside down, mirrored or scattered](see:place) or [The colours or the brightness are wrong](see:colors).",
    "**They come back again and again:** go to [The board keeps restarting](see:restarts).",
    "**A blue or red tick comes first:** unplug now, and go to [A blue or red tick, or a red frame](see:held).",
  ],
};

export const GROUPS = [
  {
    title: "The lights",
    symptoms: [
      {
        id: "dark",
        title: "The lights stay dark",
        card: "dark",
        say: "First do the [ten-second test](see:test). Watch closely, because a new board is dim.",
        causes: [
          { cause: "The four start lights appear, and then it is dark: nothing is broken.", check: "From firmware 2.2.3 on, a start animation can play in between. The start lights prove that power and data reach the panel. A new board has no days yet, so it has nothing to show.", fix: "Press the button once. Today's light comes on, in the left column in Goal mode.", proof: "seen" },
          { cause: "You are on USB and the plugs of wires 5, 6 and 7 are still off: nothing is broken.", check: "The panel has no power then. It stays dark during the whole setup of a new build.", fix: "Finish the setup, and then follow [First power-on](power).", proof: "worked out" },
          { cause: "You are on USB, and the ESP32 has no light either.", check: "Most ESP32 boards have a small red light that is on while they have power.", fix: "It is probably the cable. Go to [The computer doesn't find the board](see:port).", proof: "source", source: "https://learn.adafruit.com/resistor-fixer-case" },
          { cause: "The software is not on the ESP32 yet.", check: "You never got to the end of the [setup page](setup), where it says that your board is ready.", fix: "Take the supply out of the wall, plug in USB and let the page install it.", proof: "software" },
          { cause: "The supply is in, but no power reaches the ESP32.", check: "The small red light on the ESP32 is dark too. You can see it when the case is open. (This check is with power: only look, and touch nothing.) It works on USB and is dead on the supply? That fits too.", fix: "Unplug, and pull gently at every wire in connectors A, B, C and D, and at the plugs of wires 6 and 7. A wire that moves was the fault: strip 11 mm, push it in all the way and [make the joint again](joints). 5V and GND must not beep together before the power comes back. Nothing moves? Take plugs 5, 6 and 7 off, and measure again from the start of [First power-on](power): first the supply alone, then the panel.", proof: "worked out" },
          { cause: "A short circuit makes the supply switch off.", check: "The supply clicks, or its own light blinks. Unplug it. If the panel's 5V and GND beep together, that is it.", fix: "Go to [A check with the multimeter is wrong](see:meter). Leave it unplugged until you have found the contact.", proof: "worked out" },
          { cause: "The ESP32 has power, but its data doesn't reach the panel.", check: "The small red light on the ESP32 is on. On the supply, its power comes through the panel, so the panel has power too. Most likely it is wire 5.", fix: "Unplug. Wire 5 belongs on **D5** (GPIO 5), in the row marked **S**. One pin to the side, or in row V or G, the panel stays dark. Then read the name beside the solder dot where wire 5 ends on the panel. **DOUT**? That is the next cause. **DIN**? It must beep with D5 on the ESP32. (Not with a resistor or level shifter in the data wire: there it stays silent, although all is well.) No beep: pull at the wires in connector E, and [make the joint again](joints) if one moves.", proof: "worked out" },
          { cause: "The wrong end of the panel was kept after cutting.", check: "Look at the back of the panel, where wire 5 ends. The solder dot must be named **DIN**. If it says **DOUT**, the data goes in at the wrong end.", fix: "Compare it with the picture in [the cutting steps](cut) before you buy anything. If it really is DOUT, you need a new panel, cut [the way the guide shows](cut). The piece you have can't simply be turned around: its first column runs from the bottom up.", proof: "source", source: "https://learn.adafruit.com/adafruit-neopixel-uberguide/basic-connections" },
          { cause: "The first light of the panel is broken.", check: "Everything else is right, and it is still dark. All data goes through the first light, so when it is broken, the rest gets nothing.", fix: "You need a new panel. Think of this last.", proof: "source", source: "https://learn.adafruit.com/adafruit-neopixel-uberguide/best-practices" },
          { cause: "The ESP32 is broken, for example because it once had 5 V on a 3.3V pin.", check: "Unplug the supply and take plugs 5, 6 and 7 off. Plug in USB. The computer doesn't find the ESP32 any more, or its metal box gets hot. Try a second cable first: one that also moves files, with the wide USB-A plug on the computer's side.", fix: "Find out why before you put a new one in: do [every check before the first power](all) again.", proof: "worked out" },
        ],
      },
      {
        id: "place",
        title: "The picture is upside down, mirrored or scattered",
        card: "start-turned",
        say: "Compare the four start lights. They are the same on every board.",
        pictures: [["start", "Right"], ["start-turned", "Panel turned around"], ["start-bottom", "Other kind of panel"], ["start-mirrored", "Other kind of panel, turned"], ["start-scattered", "Panel without a zigzag"]],
        causes: [
          { cause: "Pink is on the right and the tick is upside down: the panel lies the wrong way round.", check: "Today's light comes on in the right column. The orange mark stands on its head, with its small sign on the left.", fix: "Unplug, take the front half out and lift the tray off. Turn the panel by half a turn: the first light, next to DIN, belongs at the **top left** seen from the front. [Step 2 of the assembly](panel). Turn it slowly with its wires, and if one is too short, open its lever instead of pulling. An orange mark can still be there afterwards: it has [its own reason](see:mark).", proof: "software" },
          { cause: "The tick is upside down with pink on the left, or upright and mirrored: it is another kind of panel.", check: "Its arrows start at the bottom left instead of the top left. Turning the panel only changes one wrong picture into the other.", fix: "Send it back, and use a panel whose arrows start at the top left. Or keep it and change the software. Lay the panel so that pink is on the left. Then, in `logicalToIndex_` in `firmware/src/board_renderer.cpp`, replace `(col % 2) == 0` with `(col % 2) == 1`. [How to put your own software on](own). Put `-mine` in its version number: then the board refuses our updates. Without that, an update brings the wrong picture back.", proof: "software" },
          { cause: "The picture falls to pieces: the panel's columns all run the same way.", check: "Every second column is upside down, because the panel has no zigzag.", fix: "Use a panel with a zigzag, like the one in the parts list. Or change the software, in the same place as above: replace `(col % 2) == 0` with `true`.", proof: "software" },
        ],
      },
      {
        id: "colors",
        title: "The colours or the brightness are wrong",
        card: "start-swapped",
        say: "The start lights are pink, mint, lime and orange, from left to right.",
        pictures: [["start", "Right"], ["start-swapped", "Red and green swapped"]],
        causes: [
          { cause: "The lights are very dim, or too bright: nothing is broken.", check: "A new board starts at a quarter of its brightness, so it doesn't light up the room.", fix: "Change it in the app, or on [the board's page at home](home). Without home Wi-Fi you can't change it.", proof: "software" },
          { cause: "The start lights are green, pink, amber and lime: your panel takes red and green in the other order.", check: "White days look right, and a week that the app shows in green is red-orange on the board. Nothing is damaged.", fix: "One word in the software: in `begin()` in `firmware/src/board_renderer.cpp`, replace `NEOPIXEL, Config::kLedPin` with `WS2812B, Config::kLedPin, RGB`. [How to put your own software on](own). Put `-mine` in its version number: then the board refuses our updates. Without that, an update brings the wrong picture back. You can also live with it: your days are right. But its messages swap colours too, so a **red** warning then looks **green**.", proof: "software" },
          { cause: "A green or red-orange light under a week, and the start lights are right: nothing is broken.", check: "In Goal mode the bottom light is green when you reached the week's goal, and red-orange when a finished week missed it. The app shows the same.", proof: "software" },
          { cause: "The lights look dull or foggy since the front went on.", check: "Acrylic comes with a protective film on **both** sides. Look at the edge from the side: is there a thin layer on the back too, or did glue spread over it?", fix: "Film: the front has to come off once more, and its film with it. A bigger supply doesn't help.", proof: "worked out" },
          { cause: "Squares beside a lit one glow too, only weaker: light leaks past the grid.", check: "They have the same colour and go off together with it, and the app shows only one day. The wiring is fine.", fix: "The panel probably doesn't lie flat in the light grid. Go to [The parts don't fit together, or come apart](see:fit).", proof: "worked out" },
          { cause: "The colours change by themselves or look random.", check: "The data arrives damaged.", fix: "Go to [The lights flicker](see:flicker).", proof: "worked out" },
          { cause: "The right side looks yellow or brown when many lights are on.", check: "Too little voltage arrives there, often because of a loose or thin power wire.", fix: "Unplug, and pull at every wire in A and B. Make a joint that moves again.", proof: "source", source: "https://learn.adafruit.com/adafruit-neopixel-uberguide/powering-neopixels" },
        ],
      },
      {
        id: "part",
        title: "Some lights stay dark",
        card: "days-cut",
        say: "The data goes down the first column, up the second, down the third, and so on. A light that breaks stops everything after it.",
        causes: [
          { cause: "There is no day there: nothing is broken.", check: "Only days with a press are lit. In Goal mode each column is a week, with Monday at the top and this week on the left. So a first press on a Saturday lights the sixth light, and the five above it stay dark. The bottom light is for the week's goal.", proof: "seen" },
          { cause: "From one light on, everything to the right is dark. Or old weeks go dark, one more every week.", check: "The app or the board's page still has all your days. The start lights tell you roughly where the fault is: from the left, pink sits in column 10, mint in 11, lime in 12 and orange in 13. The fault is just after the last one that shows. If none shows, but today's light works in the left column, it is before column 10.", fix: "Unplug, take the front half out and lift the tray off. Look at that place from the front and the back for a scratch, a bend, or a wire or screw that presses on it. **Did the board fall?** Then also pull at every power wire, and check that 5V and GND don't beep together, before the power comes back. A broken light needs somebody who can solder tiny parts, or a new panel.", proof: "source", source: "https://learn.adafruit.com/adafruit-neopixel-uberguide/best-practices" },
          { cause: "Only the last column is dark, or part of it.", check: "The cut was too close to it.", fix: "Unplug and look at the cut edge. 5V and GND must not beep together, and tape must cover the whole edge on both sides. Then you can keep using the rest.", proof: "worked out" },
          { cause: "One single light is dark, and the ones after it work.", check: "Press the button on a day that belongs there, to be sure it should be on. Then the light itself is broken, or something covers it from the front.", fix: "Look into its square in the light grid. If it is the light, you can live with it: the data still gets through.", proof: "worked out" },
        ],
      },
      {
        id: "flicker",
        title: "The lights flicker",
        card: "flicker",
        say: "If anything is also warm or smells, unplug it and go to [Something is hot, smells, smokes or whistles](see:hot).",
        causes: [
          { cause: "It moves for a few seconds after a press, or when a friend did their habit: nothing is broken.", check: "Those are the animations. You can change them in the app.", proof: "seen" },
          { cause: "A ground wire or the data wire is loose.", check: "Unplug, and pull gently at wires 2, 4 and 7 (GND) and at wire 5 (data), at both ends.", fix: "Make a wire that moves again. Wire 5 must sit on D5, row S: beside it, the panel hears only noise.", proof: "source", source: "https://learn.adafruit.com/adafruit-neopixel-uberguide/basic-connections" },
          { cause: "The panel doesn't understand the 3.3 V signal well.", check: "All wires are firm, and it still flickers.", fix: "Try the three small parts in [If the lights flicker](steady), one at a time and in that order.", proof: "source", source: "https://learn.adafruit.com/adafruit-neopixel-uberguide/best-practices" },
        ],
      },
      {
        id: "restarts",
        title: "The board keeps restarting",
        card: "start",
        say: "The four start lights come back by themselves. Once, after an update or a setup, is normal. An update can also install by itself. It restarts the board once, or twice if the board goes back to its old version.",
        causes: [
          { cause: "It happens when you press the button.", check: "It never happens without a press.", fix: "Go to [Pressing the button restarts the board](see:press).", proof: "worked out" },
          { cause: "It is on USB, and the computer gives too little power.", check: "The computer may warn about it. It happens more when many lights are on.", fix: "Use a USB port of the computer itself, not a hub, and a short cable. If it goes on, take USB out, and then take the panel's three plugs (**5V**, **GND** and **GPIO 5**) off, as [the guide describes](usb). They must touch nothing while they are off.", proof: "worked out" },
          { cause: "It is on the supply, and a power wire is loose.", check: "It gets worse when you move the board or when many lights are on. Unplug, and pull at every wire in A, B, C and D and at plugs 6 and 7. A crimp connector (a metal tube you squeeze) that is too big for the wire looks fine and still lets it slip.", fix: "**Leave it unplugged until this is done**, because a loose power wire can get hot or touch another. Make the joint again. [How to join the wires](joints).", proof: "worked out" },
          { cause: "The supply's plug doesn't fit the socket.", check: "It happens when somebody bumps the table or touches the cable. The plug sits loose, or gets warm. Many supplies have a plug of 5.5 x **2.5** mm. It looks the same and goes in, but it hardly touches the 2.1 mm pin.", fix: "Don't use this supply any more, because a bad contact can get hot. Use [one with a 5.5 x 2.1 mm plug](supply).", proof: "worked out" },
          { cause: "The supply is too weak.", check: "Did it get another supply, for example after moving? Its label must say 5 V and 3 A or more. The one of a router or phone is often too small. It can work with few lights and fail once many are on or the brightness is up.", fix: "Unplug it and use [a supply that fits](supply). Exactly 3 A needs no fuse, more than 3 A does.", proof: "worked out" },
          { cause: "The software is damaged.", check: "It also restarts on USB with the panel's 5V, GND and GPIO 5 plugs off.", fix: "Install it again on the [setup page](setup). Your days stay if you don't choose to erase the board.", proof: "worked out" },
        ],
      },
      {
        id: "mark",
        title: "An orange exclamation mark",
        card: "mark-amber",
        say: "The board doesn't know what day it is. Your days are safe. **The button does nothing until the mark is gone.** The small sign beside it says how far the board got:",
        pictures: [["mark-amber", "Amber sign: not on your Wi-Fi"], ["mark-green", "Green sign: on your Wi-Fi, but no time from the internet yet"]],
        causes: [
          { cause: "It comes back every time the board was unplugged: the clock doesn't keep the time.", check: "With home Wi-Fi the mark goes away by itself after a minute or so, and comes back the next time. Unplug and look at the clock. Is there a battery in it, with + where the holder shows +? It must say **CR2032** and sit tight. A CR2025 or CR2016 is as wide but thinner, so it makes bad contact, even when it is new. Then compare wires 10 to 13 with [the table](wires): SCL on D22, SDA on D21, both in row S, VCC on D21 row V and GND on D21 row G. SCL and SDA swapped looks almost right and gives exactly this fault.", fix: "**Is the battery warm, thick or empty after a few weeks?** Then don't put a new one in yet: go to [Something is hot, smells, smokes or whistles](see:hot). First VCC must beep with the ESP32's 3V3 and **not** with VIN. If it beeps with VIN, the yellow jumper on the expansion board is on 5V and belongs on 3V3. Then change the battery (CR2032) or move the wire, and set the clock once. Without an account, the setup page also says if it found the clock chip.", proof: "simulated" },
          { cause: "It is there for the first time, and the board has no Wi-Fi: its clock lost the time.", check: "The sign is amber, and you use the board without home Wi-Fi.", fix: "[Set the clock](clock) with your phone. It takes a minute.", proof: "simulated" },
          { cause: "The board should be on your Wi-Fi, but isn't.", check: "The sign is amber. Is the router on? Did its name or password change?", fix: "Once the board is back on the Wi-Fi, the mark goes away by itself. New router or password: [in an account](app), or [without one](wifi).", proof: "software" },
          { cause: "The Wi-Fi works, but not the internet behind it.", check: "The sign is green and stays for more than a few minutes. Try a website on a phone in the same Wi-Fi, with mobile data off.", fix: "Is the internet out? Then just wait, and the mark goes away by itself afterwards. If only the board has no internet, look for a router setting that blocks new devices or time servers. A clock with a good battery keeps the time through all this, so check it later, as in the first point.", proof: "software" },
          { cause: "The clock is 4 or more days behind your newest day.", check: "You had set a wrong date, or the battery was empty for a while.", fix: "[Set the clock](clock). Your days stay.", proof: "software" },
          { cause: "It looks like the letter i, or its small sign is on the left: the mark is upside down.", check: "Then the panel is the first problem, and there is a second one, because the mark shouldn't be there at all.", fix: "First go to [The picture is upside down, mirrored or scattered](see:place). Then come back for the mark itself.", proof: "software" },
        ],
      },
      {
        id: "signals",
        title: "Numbers, or blue, green or red lights in the middle",
        card: "waiting",
        say: "These are messages from the board, not faults. Find the one you see:",
        pictures: [["waiting", "Waiting for setup"], ["blue", "Blue: its own Wi-Fi is open, or it is joining yours"], ["green", "Green: it is on your Wi-Fi"], ["red", "Red: something was refused or failed"]],
        causes: [
          { cause: "Five lights, or one steady blue one: the board's own Wi-Fi is open.", check: "A new board waits like this for its setup. A board you already use shows it after somebody held the button for 5 seconds. **It comes a few seconds after every press?** Then the button stays in: go to [The button does nothing](see:button).", fix: "To close it without changing anything, hold the button for 5 seconds again, or stay off its Wi-Fi for 5 minutes. **Your days don't come back?** Then the board was probably cleared: go to [My days are gone](see:lost).", proof: "seen" },
          { cause: "One blue light that gets brighter and darker: the board is joining your Wi-Fi.", check: "This usually takes less than a minute.", fix: "After five minutes, go to [The board can't get on my Wi-Fi, or I have a new router](see:wifi).", proof: "seen" },
          { cause: "A red light for about a second, and then blue again or your normal days.", check: "The Wi-Fi refused the password three times, or the setup was refused or cancelled.", fix: "The setup page says which one it was. For the password, go to [The board can't get on my Wi-Fi, or I have a new router](see:wifi).", proof: "software" },
          { cause: "A red light that flashes every 4 seconds, and never stops.", check: "The board can't read its own memory.", fix: "Connect it [over USB](usb) and choose **Start fresh** on the setup page. That erases the board, with the days on it. In an account, the days the app already had are safe.", proof: "software" },
          { cause: "Five white digits, or three dots in a row.", check: "This isn't an error code. Somebody on your Wi-Fi is opening the board's page on a new phone, or sending an update. Ask at home.", fix: "If it is you, compare the digits with the ones on the board's page. If it isn't, don't press the button and don't read the digits to anybody. They go away by themselves, and your days come back.", proof: "software" },
          { cause: "An orange X for a few seconds.", check: "Connecting the phone was interrupted or took too long.", fix: "Start again on the phone.", proof: "software" },
          { cause: "A blue or red tick, or a red frame.", check: "The board thinks somebody is holding the button.", fix: "Unplug it now, and go to [A blue or red tick, or a red frame](see:held).", proof: "simulated" },
        ],
      },
    ],
  },
  {
    title: "The button",
    symptoms: [
      {
        id: "button",
        title: "The button does nothing",
        causes: [
          { cause: "The orange exclamation mark is showing.", check: "The button counts nothing until the board knows the day.", fix: "Go to [An orange exclamation mark](see:mark).", proof: "simulated" },
          { cause: "The lights were showing digits.", check: "The first press only puts the code away.", fix: "Press again to mark the day.", proof: "software" },
          { cause: "The app counts the press, but the lights don't change.", check: "The button is fine. The lights keep their last picture when no more data arrives, and stay dark after the next start.", fix: "Go to [The lights stay dark](see:dark), to the cause about the data. After a fall, a wire often slips out of a connector.", proof: "worked out" },
          { cause: "The light went off instead of on.", check: "The day was already marked. A second press takes it away.", fix: "Press once more.", proof: "seen" },
          { cause: "The lights don't work at all.", check: "The four start lights don't show either.", fix: "Go to [The lights stay dark](see:dark) first.", proof: "worked out" },
          { cause: "The button stays in after a press.", check: "After one press it sits lower than before, and about 5 seconds later one blue light shows. Unplug. D33 and GND go on beeping after you let go, until you press again. Then it is a button that locks (\"latching\"), and the board thinks that somebody is holding it.", fix: "**Don't plug the board in while the button is in.** That can clear your days. You need a button that comes back up by itself (\"momentary\"), like [the one in the parts list](button).", proof: "worked out" },
          { cause: "A button wire is loose or on the wrong pin.", check: "Unplug. D33 and GND on the ESP32 must beep together while you press, and only then. No beep: something between the button and the board is open.", fix: "Wires 8 and 9 belong on **D33**, one in row **S** and one in row **G**. Which one goes where doesn't matter. On D32 or D25 beside it, or with one plug in row V instead of G or S, nothing happens or [the board restarts](see:press). After moving a plug, 3V3 and GND must not beep, pressed or not.", proof: "worked out" },
          { cause: "The wires are on the wrong contacts of the button.", check: "Unplug. The two contacts you use must beep only while you press. They are often marked C and NO. The ones marked **+ and −**, or with a small lamp, are for a light in the button.", fix: "Move the wires to the two contacts that do. No single thin wire may stick out and touch the other screw.", proof: "worked out" },
        ],
      },
      {
        id: "press",
        title: "Pressing the button restarts the board",
        say: "Your days go out, and the four start lights come back. **Don't press it again while the board has power.** Each press probably makes a short circuit. Take the supply and USB out.",
        causes: [
          { cause: "One button wire is in row V instead of row S.", check: "Without power, pressing is safe. Hold the button down and measure: the ESP32's 3V3 and GND must **never** beep together, pressed or not.", fix: "Wire 8 goes on D33 in row **S**, wire 9 on D33 in row **G**, or the other way round. Row V has 3.3 V, and with the other wire in row G the button joins the two. Measure again before the power comes back.", proof: "worked out" },
        ],
      },
      {
        id: "held",
        title: "A blue or red tick, or a red frame",
        card: "tick-red",
        say: "The board thinks the button was held while the power came on. **Unplug it while you still see the sign, and don't press the button.** That changes nothing. If the button is let go after 10 seconds or more, your habit, days, settings and Wi-Fi are cleared.",
        pictures: [["tick-blue", "After 5 seconds"], ["tick-red", "After 10 seconds"], ["frame", "After 15 seconds"]],
        causes: [
          { cause: "Somebody did hold it.", check: "Plug it in again with your hands off the button. Nothing comes before the four start lights.", fix: "Read [what the times mean](hold).", proof: "simulated" },
          { cause: "It comes every time, with nobody at the button: the wires are on the wrong contact.", check: "Unplug. D33 and GND on the ESP32 beep **without** a press and stop while you press. After about 45 seconds the board gives up waiting and starts, and then opens its own Wi-Fi by itself. **Don't press the button in that time:** for the board, that is letting go, and it would clear your days.", fix: "The wires sit on C and **NC**. Move the one on NC to **NO**. No letters? Find the two screws that beep only while you press.", proof: "simulated" },
          { cause: "The two button wires touch each other, or the button is stuck.", check: "Unplug. D33 and GND beep all the time, pressed or not.", fix: "Take both plugs off D33. If the beep between the plugs stops when you loosen one screw of the button, a thin wire of one side was touching the other. If the button doesn't come back up, its nut is too tight or its hole too narrow.", proof: "simulated" },
        ],
      },
    ],
  },
  {
    title: "The computer and the setup page",
    symptoms: [
      {
        id: "port",
        title: "The computer doesn't find the board",
        say: "The small window of the browser has no line for your board. The 5 V supply is out of the wall while you try. **Is this a new build?** Then do [the checks before the first power](all) first, and leave plugs 5, 6 and 7 off.",
        causes: [
          { cause: "The USB cable only charges.", check: "The small light on the ESP32 is on, but no new line shows up when you plug it in.", fix: "Try another cable, one that also moves files between a phone and a computer. This is a very common reason.", proof: "worked out" },
          { cause: "The cable has USB-C on both ends.", check: "No light on the ESP32 at all. That doesn't mean that it is broken. Some boards leave out two tiny parts that such a cable needs before it gives power.", fix: "Use a cable with the wide, flat plug on the computer's side. Shops call it USB-A. The other end must fit the ESP32. Your computer has only small USB-C sockets? Put an adapter between them.", proof: "source", source: "https://learn.adafruit.com/resistor-fixer-case" },
          { cause: "The cable is in the wrong socket.", check: "The light is on, but no line shows up with any cable. The cable must go into the ESP32's own socket, on the small board with the metal box, and not into the one on the bigger expansion board.", fix: "Take it out and move it.", proof: "software" },
          { cause: "The line has another name than you expect.", check: "Unplug the board and watch the list. The line that goes away is your board.", fix: "Plug it in again and pick that line. [What the window looks like](port).", proof: "software" },
          { cause: "Windows has no driver for it.", check: "The Device Manager shows an unknown device, or one with a yellow sign, when you plug it in.", fix: "Install the [CH340 driver](ch340) for the ESP32 in the parts list, and plug it in again. For a board with a CP2102 chip, get the driver from Silicon Labs.", proof: "source", source: "https://www.wch-ic.com/downloads/CH341SER_EXE.html" },
          { cause: "On Linux, the line shows up and goes away again: a program for braille displays takes it.", check: "Open a terminal and type `ps -C brltty`. If a line that ends in `brltty` shows up under the headings, that is it.", fix: "**Only if nobody needs a braille display on this computer:** type `sudo apt remove brltty`. It asks for your password, which stays invisible while you type. Then plug the board in again. `sudo apt install brltty` brings the program back.", proof: "source", source: "https://support.arduino.cc/hc/en-us/articles/29350073597468-Resolve-BRLTTY-conflict-on-Linux" },
          { cause: "The browser can't reach USB.", check: "The page says so. Safari, iPhones and iPads can't.", fix: "Use Chrome or Edge on a computer.", proof: "software" },
          { cause: "The ESP32 is broken.", check: "Two cables that work with other things, two USB ports and a second computer don't find it either.", fix: "You need a new ESP32. Before it goes in, do [every check before the first power](all), because a wiring mistake would destroy the new one too.", proof: "worked out" },
        ],
      },
      {
        id: "page",
        title: "The setup page stops with a message",
        say: "Nothing on the board is lost by trying again, unless you choose to erase it.",
        causes: [
          { cause: "\"The USB port did not open\"", check: "Another program or tab is using the board, such as Arduino IDE.", fix: "Close it, also when it only shows text from the board. Unplug the board and plug it in again. On Linux you may also have to join the group `dialout` (`uucp` on Arch) and sign in to the computer again.", proof: "software" },
          { cause: "\"The board did not let us in\"", check: "The ESP32 didn't switch to its loading mode by itself.", fix: "Hold the tiny **BOOT** button on the ESP32, click **Try again**, and let go when the page moves on.", proof: "source", source: "https://docs.espressif.com/projects/esptool/en/latest/esp32/advanced-topics/boot-mode-selection.html" },
          { cause: "\"This board is not supported\"", check: "The metal box must say ESP32, without S2, S3, C3 or C6, and it needs 4 MB of memory.", fix: "Get a classic ESP32, such as the one in the parts list.", proof: "software" },
          { cause: "\"We could not read the board\", \"Writing the firmware failed\" or \"The connection is unreliable\"", check: "Something disturbs the connection: a long or bad cable, a hub, or a plug on the pins **RX0** or **TX0**, which USB uses too.", fix: "Use a short cable in the computer's own port. Unplug, and check that nothing sits on RX0 and TX0: they are right beside D21 and D22, where the clock belongs. Trying again is safe.", proof: "worked out" },
          { cause: "\"The board did not answer\"", check: "The software is on it, but it doesn't talk to the page.", fix: "Unplug USB, wait a few seconds, plug it in and try again. Still silent: another cable, then install again.", proof: "software" },
          { cause: "\"This board belongs to another account\"", check: "Somebody set it up before, or you used another email.", fix: "Click **Use another email** and sign in with the one it was set up with. If it was somebody else's, [they can remove it in the app](given), or you choose **Start fresh**, which erases it.", proof: "software" },
          { cause: "\"This board's storage is damaged\"", check: "The board can't read its own memory.", fix: "Start over and choose to erase the board.", proof: "software" },
          { cause: "\"The board found no clock chip\"", check: "Is the clock not wired yet? Then this is fine.", fix: "Unplug USB, and check wires 10 to 13 as in [An orange exclamation mark](see:mark).", proof: "simulated" },
          { cause: "\"New boards are paused\" or \"have to wait\"", check: "This comes from our server, not from your board.", fix: "Try again another day. Until then, the board works [without an account](https://justadd.one/setup/).", proof: "software" },
          { cause: "The sign-in code doesn't come, or is refused.", check: "Look in the spam folder, and check the spelling of the address. Only the newest code works.", fix: "Wait a minute and send a new one. Don't ask for several at once.", proof: "software" },
        ],
      },
    ],
  },
  {
    title: "Wi-Fi, the app and the board's page",
    symptoms: [
      {
        id: "wifi",
        title: "The board can't get on my Wi-Fi, or I have a new router",
        causes: [
          { cause: "Your network isn't in the list.", check: "The board sees only **2.4 GHz** networks, not 5 or 6 GHz.", fix: "Turn on 2.4 GHz in the router, or move the board closer. A hidden network isn't listed either: choose **Other network** and type its name.", proof: "software" },
          { cause: "The password is wrong.", check: "The page says that the router refused the password, and the light in the middle turns red for a second. The board tries three times first, so this takes at least half a minute.", fix: "Type it again. Capital letters count, and phones like to add a space at the end.", proof: "software" },
          { cause: "The network isn't found.", check: "The page says so, and the blue light keeps pulsing. The name has to match exactly.", fix: "Pick the name from the list instead of typing it. Bring the board closer to the router for the setup.", proof: "simulated" },
          { cause: "The network asks for more than a password.", check: "Hotels, offices and schools often have a sign-in page or a user name.", fix: "The board can't do that. Use a home network, or the board without Wi-Fi.", proof: "software" },
          { cause: "You have a new router or a new password.", check: "The board worked before. It keeps counting your days.", fix: "Give it the new one: [in an account](app), or [without one](wifi).", proof: "software" },
        ],
      },
      {
        id: "app",
        title: "The board isn't in the app, or it says Offline",
        causes: [
          { cause: "You are signed in with another email.", check: "An app without any board, although the setup went well.", fix: "Sign out, and use the same email as on the setup page. To have it under the other email, remove it in the app and set it up again [over USB](usb). That starts it with an empty board.", proof: "software" },
          { cause: "The setup isn't finished.", check: "The app shows a board only once its habit has a name.", fix: "Open the [setup page](setup) again and sign in. It offers to finish.", proof: "software" },
          { cause: "You set the board up without an account.", check: "Then it has a page of its own and is never in the app. The app doesn't search for boards nearby, so Bluetooth or a new install change nothing.", fix: "Use its page, or add the board to an account: take the 5 V supply out of the wall, open the case and connect [USB](usb). Don't choose to erase it, and your days stay.", proof: "software" },
          { cause: "The board has no power or no Wi-Fi.", check: "Look at the board. Dark: do the [ten-second test](see:test). An amber sign beside the orange mark: it isn't on your Wi-Fi.", fix: "Unplug the board for ten seconds and plug it in again, hands off the button. Then give it two minutes. Still offline, but other things in the house are online: go to [The board can't get on my Wi-Fi, or I have a new router](see:wifi).", proof: "worked out" },
        ],
      },
      {
        id: "address",
        title: "The board's own page doesn't open",
        say: "This is for a board without an account, and for changing the clock or Wi-Fi with the button.",
        causes: [
          { cause: "You are on the board's own Wi-Fi, and nothing opens.", check: "Is the phone still on the Wi-Fi that starts with `AddOne-`? Phones like to leave a Wi-Fi without internet.", fix: "Type `http://192.168.4.1`, with `http://` and not `https://`. Turn off mobile data and any VPN. If that Wi-Fi is gone, hold the button for 5 seconds again.", proof: "seen" },
          { cause: "You are on your home Wi-Fi, and the board's address doesn't open.", check: "The page comes from the board, not from our website. Phone and board must be on the same Wi-Fi, and **neither of them on a guest network**, because that keeps devices apart. Some Android phones can't open names that end in `.local`.", fix: "Turn off mobile data and any VPN, type `http://` in front, and use [the address with numbers](home). It can change when the router restarts. Is the board on the guest network? [Give it the normal one](wifi).", proof: "software" },
          { cause: "The page asks for the code again.", check: "That is normal in a new browser, or after its data was deleted.", fix: "Press **Show the code**, and type the digits from the lights.", proof: "software" },
          { cause: "No code shows after several wrong ones.", check: "The page says how long to wait.", fix: "If it says there were too many tries, hold the button for 5 seconds, then hold it again to go back, and try again.", proof: "software" },
        ],
      },
      {
        id: "lost",
        title: "My days are gone",
        causes: [
          { cause: "The orange mark or digits cover them: nothing is lost.", check: "The days come back when the sign goes away.", fix: "Find it under [An orange exclamation mark](see:mark) or [Numbers, or blue, green or red lights in the middle](see:signals).", proof: "simulated" },
          { cause: "Only the oldest column went dark: nothing is broken.", check: "It is one column at the right edge. Does another week go every Monday, long before that? Or is more missing? Then go to [Some lights stay dark](see:part): your days are safe. The board shows 21 weeks in Goal mode, or 168 days in Simple mode. Then the oldest ones make room.", proof: "software" },
          { cause: "The board was cleared.", check: "It shows five lights, with blue in the middle, and they stay for more than 5 minutes. Somebody held the button [while it got power](hold), for 10 seconds or longer. If your days come back within 5 minutes, only its own Wi-Fi was open.", fix: "**In an account**, take the 5 V supply out of the wall, open the case, and connect it to the setup page [over USB](usb) with the same email. Leave all plugs on, and **don't choose to erase it or Start fresh**. It then gets the days back that the app already had. Without an account they are gone.", proof: "software" },
          { cause: "Somebody chose Start new habit.", check: "The habit has another name or an empty board in the app too.", fix: "The board is fine, and it counts the new habit from that day on.", proof: "software" },
        ],
      },
      {
        id: "update",
        title: "An update doesn't stay on the board",
        causes: [
          { cause: "The power went off too soon.", check: "The app said that it is installed, and later the old version is back. The board tries a new version first and keeps the old one as a spare. If the power goes off in the first minutes, it takes the spare.", fix: "Install it again, and leave the power on for ten minutes. Your days stay. If the old one comes back although the power stayed on, keep using it, and tell us in [Discussions](discussions) which version it was.", proof: "simulated" },
          { cause: "The board refuses a file on its own Wi-Fi page.", check: "It takes only a newer version than its own, and only if it has no account.", fix: "Use `firmware.bin` from the newest [release](releases). A board in an account gets its updates in the app.", proof: "software" },
          { cause: "The page on the phone doesn't let you choose a file.", check: "You are in the small window that opened by itself.", fix: "Open `http://192.168.4.1` in Safari or Chrome instead.", proof: "software" },
          { cause: "It runs software you changed.", check: "Its version, shown in the app or on the board's page, has `-mine` in it. Then it refuses our updates, so that yours stays.", fix: "Go back to ours over USB, on the [setup page](setup).", proof: "software" },
        ],
      },
      {
        id: "day",
        title: "The wrong day or time",
        causes: [
          { cause: "The time zone is another one.", check: "It is wrong only in the evening or in the morning. You moved, or the setup was done on a computer with another time zone.", fix: "Change it in the app. Without an account, save once from a phone that has the right time.", proof: "software" },
          { cause: "A press after midnight counts for the new day, or for the old one.", check: "**A new day starts at** decides that.", fix: "Set it to 03:00, and late hours count for the evening before.", proof: "software" },
          { cause: "The clock is off.", check: "You use the board without Wi-Fi.", fix: "[Set the clock](clock). On Wi-Fi it corrects itself.", proof: "software" },
        ],
      },
    ],
  },
  {
    title: "While you build",
    symptoms: [
      {
        id: "meter",
        title: "A check with the multimeter is wrong",
        say: "Leave the power off until it is right. Touch the two tips together first: if that doesn't beep, it is the multimeter. A steady beep counts, a short chirp doesn't. [Where the tips go](tips).",
        causes: [
          { cause: "5V and GND beep together, and nothing is connected to the panel.", check: "The fault is in the panel, most likely at the cut edge, where copper touches copper.", fix: "Look at the edge under a bright light for a thin bit of copper that bends over to its neighbour. Trim it off with small sharp scissors, and measure again. Then tape both sides with polyimide tape. **Does it beep only since the tape is on?** Then the tape is metal, such as aluminium tape. Take it off. If it still beeps, don't use the panel.", proof: "worked out" },
          { cause: "5V and GND beep together only once the wires are in.", check: "Take the wires out of A, B, C and D one after another until the beep stops.", fix: "Look at the last one you took out: a thin wire that sticks out, bare metal that touches, or a wire in the wrong connector.", proof: "worked out" },
          { cause: "The pin for 5V, or the panel's 5V, beeps with 3V3 instead of VIN.", check: "The red plug (wire 6) is one or two pins away from where it belongs. The same row has 5V and 3.3V pins.", fix: "Pull plugs 6 and 7 off. Find the 5V pin nearest D13: it beeps with VIN and not with 3V3. Cover the other three. On a new build, plugs 6 and 7 stay off until [First power-on](power) tells you to put them on. **If it already had power like this, the ESP32 may be broken.** [How to find the pin](pins).", proof: "worked out" },
          { cause: "The panel's 5V beeps with GND on the ESP32.", check: "Wires 6 and 7 are swapped, or 5V and GND touch somewhere.", fix: "Go by the names printed on the panel, not by the colours of the wires. Swap them and do the whole check again. **If it already had power like this, the ESP32 may be broken.**", proof: "worked out" },
          { cause: "The clock's VCC beeps with VIN instead of 3V3.", check: "The yellow jumper on the expansion board is on 5V.", fix: "It is the small plastic cap that joins two pins. Put it on **3V3**, and measure again. 5 V can damage the ESP32 and the clock's battery. **If the board already had power like this**, look at the clock's battery before you go on: swollen or warm, go to [Something is hot, smells, smokes or whistles](see:hot).", proof: "worked out" },
          { cause: "The voltage has a minus in front.", check: "The red tip is on the minus wire.", fix: "Swap the tips. Then mark the wire that is really +, whatever its colour.", proof: "worked out" },
          { cause: "The supply doesn't read 4.75 to 5.25 V.", check: "9 or 12 V: it is the wrong supply, and it would destroy the board. 0 V: the dial is not on DC volts, the plug isn't all the way in, or the supply is broken.", fix: "Use [a 5 V supply](supply).", proof: "worked out" },
          { cause: "A wire doesn't beep from end to end.", check: "The tip may sit on glue or plastic. Scrape the dot clean and try again.", fix: "Still nothing: the wire isn't all the way in its connector, or the plug is badly crimped. Make it again and pull.", proof: "worked out" },
        ],
      },
      {
        id: "fit",
        title: "The parts don't fit together, or come apart",
        causes: [
          { cause: "The panel doesn't lie flat in the light grid.", check: "Look at the back of the grid. The 34 small channels along its two long edges must be open. In files from before 26 December 2026 they were closed, so the panel rocks a little and light leaks into the squares beside a lit one.", fix: "Cut the thin walls away with flush cutters, as in [Which light grid?](grid), or print the grid again. Nobody has tried the cutting yet.", proof: "worked out" },
          { cause: "The tray doesn't snap in, or the halves don't close.", check: "A wire or a connector is trapped.", fix: "Move it. Don't press harder, because a pinched power wire can make a short circuit.", proof: "worked out" },
          { cause: "The four screws at the back don't catch.", check: "They have to cross 40 mm of open space first, so this is hard for everybody.", fix: "Lay the case on its face with something soft, about 5 mm thick, under the light grid, and start all four before you tighten one. [More tips](close).", proof: "seen" },
          { cause: "The screws spin and never get tight.", check: "A nut is missing or not all the way in its slot.", fix: "[Slide it in from the side](nuts).", proof: "worked out" },
          { cause: "The front keeps coming off, or the case is bent.", check: "Lay the case on a flat table. If it rocks, or an edge isn't straight any more, it got too warm: on a sunny window sill, above a heater or in a car. PLA, the usual filament, starts to soften at about 50 to 60 °C.", fix: "More glue doesn't help. Unplug it, and check that no wire is squeezed. Print the bent part again, best in PETG, and put the board in a cooler place.", proof: "worked out" },
          { cause: "The button doesn't go in, or its nut doesn't grip.", check: "Compare the button with [the two cases](button). The wall is 10.4 mm thick in case A.", fix: "Widen a drilled hole a little at a time. A button with a short thread needs case B.", proof: "worked out" },
        ],
      },
      {
        id: "hot",
        title: "Something is hot, smells, smokes or whistles",
        say: "**The supply is out of the wall and USB is out of the computer.** Let everything cool down. Every check below is done without power, and it stays unplugged until you have found the cause.",
        causes: [
          { cause: "A joint is loose.", check: "A connector is hot or has turned brown. Pull each wire: none may move.", fix: "Cut the damaged end off and make the joint again with a new connector. [How to join the wires](joints). Then do [every check before the first power](all) again, before it is plugged in.", proof: "worked out" },
          { cause: "+ and − are swapped.", check: "The wire you measured as + must be in connector A, together with the panel's 5V.", fix: "Swap them back, but don't plug it in yet. The panel and the ESP32 may be damaged. Let somebody who knows electronics test them, or replace them.", proof: "worked out" },
          { cause: "There is a short circuit.", check: "5V and GND beep together.", fix: "Go to [A check with the multimeter is wrong](see:meter).", proof: "worked out" },
          { cause: "The supply is the wrong one.", check: "The label must say 5 V. Above 3 A it needs a 3 A fuse in the red wire.", fix: "Use [a supply that fits](supply).", proof: "worked out" },
          { cause: "The clock or the ESP32 gets hot.", check: "One of them had 5 V on a 3.3 V pin. The clock's VCC must beep with 3V3 and not with VIN, and wire 6 must sit on the 5V pin.", fix: "First find the wrong wire or jumper and put it right, because it would destroy a new part too. Then replace the hot part, and do [every check before the first power](all) before the power comes back. If the battery of the clock is swollen or warm, don't touch it with bare hands, and take it to a place that collects batteries.", proof: "worked out" },
          { cause: "It only makes a thin, high whistle, and nothing is hot or smells.", check: "Is it the supply? Parts in a supply can whistle while they work, often more with many lights on. That alone is not a danger, but it can also mean a badly made or failing one.", fix: "Leave it unplugged if it is new, crackles, gets louder or gets hot, and use [another supply that fits](supply).", proof: "source", source: "https://www.howtogeek.com/200466/why-do-some-ac-adapters-and-power-supplies-make-a-whining-noise/" },
          { cause: "You found nothing.", check: "Do [the whole list before the first power](all) again, one line at a time.", fix: "Still nothing? Don't use it. Ask somebody who knows electronics to look at it with you.", proof: "worked out" },
        ],
      },
    ],
  },
];

export const ASK = {
  title: "Still stuck?",
  text: "Ask in [Discussions](discussions), where other builders can see it. It is one person's project, so an answer can take a while, and nobody can promise one. These four things save the most time:",
  points: [
    "What the lights do in the [ten-second test](see:test), best with a short video",
    "What you see, and since when: a new build, after an update, or a board that worked before",
    "A photo of the wires on the expansion board, with the pin names readable",
    "What you have already checked, and what the multimeter showed",
  ],
  after: "Leave out your email, your Wi-Fi name, addresses of the board and QR codes. An AI agent can go through this list with you too, but it can't see your wires: the multimeter decides.",
};

export const PROOF = {
  seen: "seen on a real board",
  simulated: "tried on a simulated board",
  software: "read in the software",
  source: "from",
  "worked out": "worked out, not seen yet",
};
export const symptoms = GROUPS.flatMap((group) => group.symptoms);
