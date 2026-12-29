# What the real board shows during browser setup, firmware 2.0.0 (`1bfa46d`)

Rows and columns count from 0 at the top left. "Middle" is row 4, column 10. A new board is dim: level 11 of 255.
SEEN = seen on a real board. CODE = read in the source, not seen by us.

| Step | Real board | Source |
|---|---|---|
| Plugged in, empty chip | Dark. | CODE |
| Connect and check, board already runs AddOne | It restarts when the page connects: dark, then the start mark (see Restart). When the page then reads the chip, the lights freeze: dark, or the last picture. | CODE |
| Erase and write | Nothing is drawn. The lights stay as they were, normally dark. A picture can stay frozen on it. | CODE |
| Restart after the install | Dark for a moment, then the start mark, one light every 0.12 s: (4,9) pink 255,50,150; (5,10) mint 50,255,200; (4,11) lime 200,255,50; (3,12) orange 255,150,50. Stays 0.8 s after the last one, fades out in about 0.25 s. | CODE |
| New board, waiting for Wi-Fi details | Five steady lights: middle blue 70,146,255; the four corners turquoise 60,214,215. No movement, for as long as it takes. | SEEN (5 lights, 06:20 UTC); exact colours CODE |
| Joining Wi-Fi | Only the middle light, pulsing blue 70,146,255. One pulse every 1.5 s, down to nearly off. Goes on during all tries, for minutes if needed. | SEEN (blinking blue for minutes); timing CODE |
| On the Wi-Fi, joining the account | The board is busy with the server, so the middle light freezes at whatever brightness it had, for up to a few seconds. Green 120,224,138 in the middle only if the first request to the server fails and it tries again. | CODE |
| Joined | No success light. It goes straight to the normal screen. | CODE; fits the dark board we saw |
| First normal screen, no days yet | **Completely dark.** Not a fault. | SEEN |
| First normal screen, with days brought back | The days, white by default, and the weekly row at the bottom: green reached, red-orange missed. | CODE for this step |
| First normal screen, time not known yet | Orange exclamation mark at columns 9 to 11 and a small Wi-Fi sign at columns 13 to 17, 13 lights, until the time arrives. | CODE |
| Button press on the normal screen | Today's light goes on at once. | SEEN |

## Errors

| What went wrong | Real board | Source |
|---|---|---|
| One failed try to join | No change: it keeps pulsing blue and tries again after a minute. | CODE |
| Password refused three times in a row, setup refused by the server, or 20 minutes over | Middle light red 255,0,0, at least 1.1 s. A new board then opens its own Wi-Fi: steady blue in the middle, normally without the corners. A board that was set up before goes back to its saved Wi-Fi and its normal screen. | CODE |
| Cancelled on the page | The same as the line above. | CODE |
| Storage fault, needs a full erase | Red in the middle for 1.1 s, every 4 s. | CODE |

## What the page can rely on

- Since the button and clock test runs before Wi-Fi, a new board shows only the blue middle light at that step: the test closes the board's own Wi-Fi, and the corners go with it. SEEN on a real board, 2026-12-28.
- The page knows that the board joined from the board's message over USB or from the server, not from its lights.
- Safe to say: "a blue light in the middle" before Wi-Fi, "the middle light pulses blue" while joining, "your board is dark now, that is normal: press the button" at the end.
- Nothing on the real board moves during the install.

## What changes after 2.0.0

- Every start, 2.1.0 and 2.1.1 only: white lights fall into columns that turn green and gather into the AddOne mark. Seen after an update. About 3.7 s.
- Every start, from 2.1.2: the AddOne mark exactly as in 2.0.0 (see "Restart after the install" above).
- On the Wi-Fi: the middle light turns green at once, also while the board talks to the server, and stays green for 1.8 s after it has joined. A button press ends it.
- A refused password is tried again after 3 s, and a join that hears nothing after 20 s, instead of once a minute. Three refusals in a row, over at least 30 s, mean a wrong password.
