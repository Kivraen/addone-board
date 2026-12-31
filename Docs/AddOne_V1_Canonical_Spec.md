# AddOne V1 Canonical Spec

Last locked: March 19, 2026. Setup, recovery and button rules updated December 13, 2026 for R5 (see "Setup and recovery from R5"; not released).

This document is the canonical product and UI spec for AddOne v1.
If another doc conflicts with this one, this file wins until an explicit new decision is made.
Live project status lives in ROADMAP.md.

## Product Summary
- AddOne v1 is a `single-owner`, `single-button`, `single-habit`, `cloud-backed`, `offline-tolerant` product. One account may own up to 5 boards (decided 2026-12-13); each board has its own habit and settings, and Home swipes between them.
- From firmware 2.0.0 an account is optional (the maintainer, 2026-12-21). A board can be set up over USB and used with no account and no server, and changed or updated later from its own page on its own Wi-Fi (hold the button 5 s); the app, sharing and over-the-air updates need an account.
- The device remains the main daily ritual.
- The app is part of v1, but it is not the main daily interaction surface.
- The app handles setup, Wi-Fi recovery, settings, history correction, and live today control while the device is online.

## Locked Hardware And Device Behavior
- Final hardware is `1 button + LED matrix + RTC`. The ambient light sensor is optional since 2026-12-22: the build guide starts without it, the firmware keeps its support.
- Removed from the shipped product: `second button`, `rotary encoder`, `haptic`, `multi-habit`, old browser UI.
- Normal idle screen is `habit grid only`.
- Daily device action is `short-press toggle` for today.
- Holding the main button for `5 seconds` in runtime enters Wi-Fi recovery.
- Holding the button from power-on (shipped firmware): 3 to 5 s arms bench QA mode, 5 to 10 s opens Wi-Fi recovery, 10 s starts a factory reset at once. Firmware with board identity (R2) and later changes the long end; see "Setup and recovery from R5".
- If RTC/system time is not trustworthy, the device must show a dedicated time-error state and block normal tracking until time is repaired.
- Rewards are out of scope for first-user v1.

## Board And Habit Rules
- **One habit rule (decided 2026-12-12, permanent; confirmed 2026-12-28):** a board carries exactly one habit at a time. The owner can end it and start a new one. The old one and its days stay saved in the account, without a page in the app that shows them. Followers and who sees the board stay as they are, because people follow the board; `Start new habit` says both. A second habit needs a second board, up to 5 per account. The same rule applies to accounts without a board: one habit at a time (see "A habit without a board"). The app never offers several habits on one board.
- Board is `8 x 21`.
- **Modes (decided 2026-12-13; built, not yet released).** A board runs one of two modes. A mode is a recipe: a small validated description that one engine in the firmware, cloud and app follows, never code. The binding contract is in [board-recipes-design.md](plans/board-recipes-design.md).
  - `Simple`: one pixel per day, no goal and no weeks. All 8 rows are days; a column holds 8 days and fills top to bottom from the habit start; the newest column is leftmost; when the grid is full the oldest column scrolls off the board and stays in the app. The app shows streak, days logged and the last 30 days.
  - `Goal` (weekly goal; the default for a newly set-up board, 3 days a week, changed 2026-12-22; what every board ran before modes): the rules in the lines below.
  - A new board starts with the default habit name `Main habit` in Goal. During setup the owner may pick the mode, rename the habit and, for Goal, set the goal. The owner can switch mode later; recorded days are kept.
  - A board on firmware without modes stays in Goal, and the cloud refuses to set it to Simple until it is updated.
- In Goal mode:
- Current week is the leftmost column.
- Older history moves to the right.
- Default board origin is `Monday` at the top-left pixel.
- `Row 8` is `weekly success/fail` for each week column.
- User sets a `weekly target` from `1-7`.
- **Week judging (one rule for board and app, decided 2026-12-14):** the habit start date is just a start date. Weeks wholly before it are dark (not judged) and days before it never count. The start week is judged only if the goal could be met from the start date: the days from the start date to Sunday, start day included, must be at least that week's goal; otherwise it stays dark, never red (goal 4 with only 2 days left is dark). If it could be met, it is judged like any week, counting only days from the start date (goal 3, start Wednesday, nothing or only Saturday done: missed). Every later week that has ended is judged: met if its done days reach its goal, missed otherwise, including empty weeks and weeks the board was off. The current week shows met once reached and is otherwise dark. A week with no goal (a Simple stretch) is dark. The board keeps no judgments: it recomputes every week from its day log, start date and week goals after any change and at boot, so moving the start date, editing a day, changing a week's goal or adding Goal to a Simple board always gives the picture the app draws. The start date is the cloud's: the board takes it from the cloud and keeps it (also when its clock goes back), and the cloud sends it again whenever the board reports another. A start the board only guessed (no start from the cloud yet: an upgrade, a reset, a restore without one) never makes a week red that the board showed dark, and a board with nothing recorded judges no week until its first press. If its clock is put back to before the cloud's start, the board keeps that start but counts and places presses from the corrected day until its clock reaches the start, so no press is lost. Boards on firmware before 2.0.0 (no recipe engine) still judge the start week by their first done day; the app draws each board by the rule its firmware runs.
- Current runtime week-start is locked to `Monday` until app and firmware both support another explicit mode without parity risk.
- Timezone stays fixed until changed manually.
- Device timezone remains the canonical schedule and reset timezone.
- Any future viewer or display timezone must stay separate from the device timezone control.
- A board whose snapshot carries `tz_table` (firmware 2.0.0 and later) knows every IANA time zone, and the app offers it all of them, by city or country. An older board runs an unknown name on Pacific time without saying so, so for it the app, and the account setup for every board, stay with:
  - `UTC`
  - `America/Los_Angeles`
  - `America/Denver`
  - `America/Phoenix`
  - `America/Chicago`
  - `America/New_York`
  - `America/Anchorage`
  - `Pacific/Honolulu`
  - `Europe/Warsaw`
  - `Europe/Kyiv`
- Beta also allows an advanced `fixed UTC offset` mode in `15-minute` increments.
- Fixed UTC offsets are not regional timezones and do not auto-adjust for daylight saving time.
- Day reset defaults to midnight local, with user-configurable reset time.
- No formal skip/pause state in v1.
- History editing changes daily cells only; weekly success/fail always auto-recomputes.
- History names its dates: the selected column as a date range, with "This week" for the current one, and on a computer a date over every column. Each day says its own date to a screen reader.
- In Simple, history can be edited by date from the habit start to today, at most 167 days back.
- History edit is `live-only` and uses `Draft + Save`.
- Device-affecting settings are also `live-only` and count as saved only after device confirmation.
- Canonical runtime board projection, parity rules, and rebuild constraints are locked in AddOne_Runtime_Consistency_Rebuild.md.

## App And Cloud Model
- Normal app control is `cloud-backed`.
- Device core always works locally even when cloud or Wi-Fi is unavailable.
- Cloud backup is `automatic` whenever the linked device is online.
- Remote app completion is allowed only during a live device session.
- If the device is offline remotely, the app is `read-only` for device-affecting actions.
- `Offline` is only for a board that is away. On Home it is a button: a short sheet says to check the home's Wi-Fi first, then to replug the board, and offers `Reset Wi-Fi settings` above a white `OK`. Home has no `Reconnect board` button, so nobody resets a board only because the internet is out (the maintainer, 2026-12-24). A board that was reset keeps its button. When the phone has no internet or the server does not answer, Home says `No connection`, shows the last days and holds the check-in.
- A friend's board that wasn't heard of for ten minutes: their card and page say `Board offline` in place of `Not yet today` (with a nudge that waits for it: "Board offline · Nudge waiting"), because a check-in there may not have reached us. Only people who follow each other see it. Checked in or a complete week stays as it is, and it can be nudged or cheered: both reach the board when it is back.
- A day that is done looks done in both cases. A check-in made without a connection is not sent later.
- The app projects the current logical board from the latest confirmed runtime snapshot plus the device's `timezone`, `reset time`, and `week start`.
- If a live board is projected ahead of the latest snapshot, the app should request one fresh runtime snapshot and keep today control locked until it settles.
- Online device delivery should use a `realtime command transport`, not periodic polling as the primary path.
- Supabase remains the product source of truth; realtime transport is the low-latency delivery lane for online devices.
- Device is the runtime source of truth for board state and device-affecting settings.
- Cloud mirrors only `device-confirmed apply` or `device-originated runtime snapshots`, never app intent alone.
- Runtime snapshots should use the same realtime lane as online commands whenever possible; direct cloud HTTP snapshot upload is fallback only.
- Polling remains a `fallback and backlog recovery path`, not the long-term user-experience standard.
- The app requires sign-in.
- Current app auth flow is `email OTP`.
- Future auth can add Google or password-based login later without changing the data model.
- `People` (was `Friends`) is how boards are shared (decided 2026-12-23, replaces share codes and the invite link; part of the release being prepared, live once the server's community switch is on):
  - Anyone can follow anyone. There is no separate sign-up, no handle to pick and no request to approve.
  - People opens with the boards of those you follow: that is what the page is for. No tabs and no filters (the maintainer, 2026-12-28). `Find people` opens from a button beside the title (`Find new`, the maintainer, 2026-12-29: the title already says People; read out as `Find new people`) and from a card after the last board. It is a page of its own with a search and `Everyone`: the boards shown to everyone, latest check-in first, without those you already follow. Somebody followed there stays in place until the page is opened again. Under the title of People one small line says how many follow you, with their pictures lying over each other; it opens the list of followers, where you can follow back. While somebody is new it says `1 new follower`, until you open the list, follow them back, or a week has passed. Without a follower there is no line. On a wide window the followers stand beside the boards.
  - `Everyone` leaves out your own boards, also in its search (the maintainer, 2026-12-23), and boards without a check-in for 21 weeks: by then all their lights are out. A new board is there from its first report, also without a lit day (the maintainer, 2026-12-27). It counts from the moment it was added, so it starts near the top and goes down until its first check-in; a report alone moves no board up. In its first 7 days its card says `New`, in a small tag that looks like a tiny board: white pixel letters, with color passing through the lights behind them (the maintainer's choice of six, 2026-12-27). The color stands still for people who asked their device for less motion, and further down the list. Every person there has one full card, with the board they used last. Someone with more boards has one card too: the large board is always the same size, and all of theirs stand small in a row below it (the maintainer, 2026-12-28). A swipe or a tap on a small one brings it to the front, and `Follow` is about the one in front. In search the card has only the boards that were found. The list is read in pages: a board on a later page joins its person's card once it is read, and their own page always has all. On the card: the person and `Follow` on top, then the board, the habit below it, in the same order as on People (the maintainer, 2026-12-24). For somebody who follows you the button says `Follow back`.
  - Every person in People is shown with their @username, because two people can share a name (the maintainer, 2026-12-23). Small cards and the list to arrange have less room: there it stands only when somebody else you follow has the same name.
  - People has each person once, by their last check-in: who checked in today is on top, so a cheer is one tap away, then the others by the last day that is lit (the maintainer, 2026-12-28; no row of people's pictures above it). The order stands still while the page is open. Up to eight people are full cards. With more, up to eight who checked in today are cards and the others are lines under "More people"; from ten people there is a search. Opened with a tap on a habit in Home's list, the page goes to that board, in front on its card; whoever would only be a line comes first as a card. "Today" is the day the board shows as today; for a board that hasn't been heard from since, it doesn't count.
  - **Your own order** (the maintainer, 2026-12-30, of three ways): a small sort button on People has `Automatic`, `My order` and `Arrange…`. Home and People each have an order of their own, and moving somebody on one page changes nothing on the other (the maintainer, 2026-12-31; until app 2.12.1 it was one order, and both pages go on with a copy of it). Automatic is how it starts and stays for whoever never touches it: Home puts who needs you first, People the latest check-in. On Home the own order is made by holding somebody and moving them, and `Sort automatically` under the list ends it. On People it is made with `Arrange…`: the cards on People make way for a short list of names, each with its board, to move by a handle, until `Done` (the maintainer, 2026-12-30); arrow keys and a screen reader can do it too. It is kept on the device for each account, like the order of the own boards. Somebody new comes last; with `Automatic` it is kept for later. In a long list the first eight of it are the large cards.
  - **Large or small cards** (the maintainer, 2026-12-30): a button beside the sort button switches People between one large card for each person and small ones, two beside each other. Large is how it starts; the choice is kept on the device. A small card is one board, so somebody with two boards has two: the face with Cheer or Nudge, the board, the name, the habit and how far this week is. A tap opens the person's page. With very large text they stand one below the other. With small cards everybody is one, however many there are; the order is the same as with large ones.
  - **Who is on Home** (the maintainer, 2026-12-30): everybody I follow at first, also somebody new. Holding anybody on Home lifts all rows a little, like the icons on an iPhone (the maintainer, 2026-12-31): each person has a minus where Cheer or Nudge was, which takes them off Home at once, and can be moved. `Undo` and `Done` stand beside the heading; `Undo` takes the removals back one by one until `Done`. While the rows are lifted a tap on one opens nothing, and leaving Home ends it like `Done`. In a browser on a phone a resting finger scrolls, so there `Arrange` under the list lifts the rows and a face is the handle. The switch `Show on Home` on their page brings them back. They stay followed and stay on People. Kept on the device for each account, with `Automatic` and `My order` alike. No button for more beside Cheer and Nudge on a card: a tap on it opens the person's page, which has everything else.
  - **The person's page** keeps its arrangement (the maintainer, 2026-12-30, who saw it beside one with titled groups and liked it as it is), from the top: who it is with Cheer or Nudge, the board with its numbers, the switch `Show on Home`, the switch `Flash my board when they complete` with animation, speed and time under it while it is on (a sound would be one more row there), and at the end share, `Choose boards` and unfollow. Copy link, remove follower, report and block are in the menu at the top right.
  - **All boards or only some** (the maintainer, 2026-12-28; migrations `20261231150000` and `20261231160000`): with one board `Follow` follows the person, without a question. With several it opens one sheet: `All boards`, new ones too, is on, and under it stands a switch for each board. `All boards` off leaves only the board that was in front. Who picked boards gets no later one by itself, also not one that was hidden and is shown again; it shows up in `Everyone` as any other. The same sheet changes it later (`Choose boards` at the end of the person's page, or the icon on Find people) and has `Unfollow` for all of them. Cards, cheers, flashes and notifications go by the boards followed. A person's page shows every board I may see. `Follow` stands beside the name and is about the board in front, on cards and on the page; once followed only Cheer stands there on People and on the page, and the page ends with `Unfollow` (the maintainer, 2026-12-29); Find people and lists show a small round icon. The icon shows one person with a check, or two people when you follow each other. The owner's list of followers says `Follows only Gym`. A hidden board is never shown, counted or named to somebody who may not see it. Followers and following count people. Apps up to 2.5.0 know only the person: their `Follow` takes all boards, their `Unfollow` ends all.
  - The boards of one person stand in the same order everywhere in People: by habit.
  - Search on `Find people` finds any shown board by its owner's name, @username or habit (with an @ in front, only usernames), also the ones left out of the list. Hidden boards are never found.
  - Someone with a board who wasn't asked in setup is asked once, `Share your board?`. The question is the whole People page: nothing of other people is read or shown before the answer, also on a page opened by a link (the maintainer, 2026-12-24). Their boards stay hidden until they say yes. Either answer opens People. Someone without a board isn't asked, also when they have a habit in the app.
  - Setup asks the same question, as its last step before it ends, with `Share my board` as the main button and `Keep private` beside it. Nothing is chosen before a tap (the maintainer, 2026-12-27; replaces a first board that was shown from the start). The page is short (the maintainer, 2026-12-27): one line on why, a card with the name, @username, habit and board as others will see them, and one line for what each answer means. `Keep private` also hides a habit in the app that is shown; then the page says so. Whoever has no @username chooses it there: it is suggested from the name, and a taken one is answered with another idea. It is saved only with `Share`, before the board is shown. App, People and the setup page use the same words. It asks whoever hasn't answered yet, also someone with boards from before. Setup left before the answer: the board stays hidden, and People asks. If the board has no habit yet, People offers `Finish board setup` in place of `Share my board`, with `Keep private` still beside it. The answer holds for boards added later; setup says in one line whether the new board is shown or private. Any board can be hidden or shown later, from Profile (`Who sees your board`).
  - When A follows B, also only one board of B, B sees A's boards, also when they are hidden from everyone else. The app says so before every follow by someone with a hidden board. When A follows no board of B any more, that ends. Boards added or shown later reach the people who follow all of their owner's boards.
  - Hiding a board keeps its followers; the owner can remove one follower or all of them. Block and report work on every person.
  - A new follow starts with `Flash my board when they complete` on and an animation picked at random for that person (the maintainer, 2026-12-23). The follower can change the animation, speed and time, or turn it off, on that person's page. A later board of the same person takes those settings, and starts off when any of their boards is off. Follows from before keep theirs. A board plays at most 20 flashes in 24 hours, at most 5 from one person, none from 22:00 to 7:00 in its own time zone, and none while its own switch is off. Trying an animation in the app works at any hour.
  - Friends connected by a share code keep exactly what they see: they are under Following from the first day. A share code, old or new, never opens the hidden boards of the person who used it. The app no longer shows or takes codes. A request still waiting from an older app version shows on People until it is answered.
- Email remains the auth credential and account identifier, not the friend-facing social label.
- Social profile completion should happen outside core device onboarding; onboarding remains focused on getting the device online and claimed.
- Activity feed, reactions, comments, and shared-goal challenge groups are future-facing unless explicitly pulled into scope later.
- Ownership model: each board has a single owner; one account may own up to 5 boards (decided 2026-12-13).
- Several boards on one account (2026-12-26), the same in the iPhone app and in a browser:
  - Each board has its own habit, days, colors, time zone, settings and visibility. A press or a check-in counts for that board alone, also when two boards have the same habit.
  - Home shows one large board at a time and, below it, all of them small in a row (the maintainer, 2026-12-28; the same row as in People). A tap or a swipe brings one to the front. Then only the large board moves, in from its side, also past others straight to the one tapped. Everything else stays where it is: numbers count to their new value, their plots take the new shape, name and day change in their place (the maintainer, 2026-12-29). A check-in counts only for a board that stands still. A light under each shows its color once today is done. The row is in the middle; when not all fit, it starts at the left, scrolls, and the last one is cut off. With one board there is no row.
  - `Your boards` (from a long press in that row, or from Settings > General) lists all of them with today's state, opens one, adds one and sets their order. The order is kept on the device; the habit keeps its place when it moves to a new board. New boards come last.
  - Two boards with the same habit name are called by their place on Home wherever one is picked: "Read (board 2)".
  - A board that is offline, updating or being removed affects no other board, and no action ever lands on another board than the one it was meant for.
  - Moving a habit replaces the habit on the board it moves to, and the old board leaves the account. The app names both habits before it does.
  - At 5 boards the app and the setup page say so before anything is set up, and how to make room.
  - Two people at home: a board has one owner. Someone else can press its button or follow it, or both use one account.
- A habit without a board (2026-12-26; the maintainer's yes the same day), the same in the iPhone app and in a browser:
  - Home without a board has the button `Start in the app` and, quieter below it, `Set up my board`. The first opens one page: the habit's name, its minimum, a weekly goal or none. Then Home looks and works as with a board: the same lights, check-in, history, colors, goal and statistics.
  - One habit per account, and only while it has no board. It never counts as one of the five boards.
  - It has no board to wait for: a check-in is saved by the server at once and needs an internet connection. It is never `Offline`, has no Wi-Fi, reset or update pages, and says `In the app` where a board says how it is connected. Two phones and a browser show the same days.
  - Time zone, day reset and week start work as on a board. A day can be filled in later through History, and the start can be moved back, at most 10 years.
  - **It moves onto a real board with everything:** name, goal, days, colors, followers. Setting up a new, empty board moves it without a question. The app waits until the board has said which days it holds; after 20 seconds without an answer it asks. The server checks as well: a habit that nobody was asked about never replaces days on a board, and it moves only out of the app, never off another board. A board that brings days of its own asks first: `Move it` replaces the habit on that board, `Keep both` gives the board its own habit and leaves this one in the app until it is moved or deleted. If the move fails, nothing is lost: it can be done again, or both are kept. The habit keeps its time zone and the hour its day ends; brightness stays the board's.
  - **The way back:** whoever removes their only board can keep its habit in the app, with all days.
  - Private from the start, also for someone who once chose to show their boards: that answer is about boards. The owner can show it in its settings: then people who look them up see it and can follow. It isn't listed under `Everyone`, whose cards are boards. `Show my boards` leaves it as it is, `Keep private` hides it too. Moving to a board never shows it to more people: unless the owner has said that everyone may see their boards, it is hidden from then on, whoever follows it goes on following, and People asks, as for every first board.
  - The owner can follow others and be followed. Flashes need a board.
  - `Delete this habit` in its settings removes the habit and its days after a warning. Deleting the account removes it too.
  - The server holds a number of these habits, so that boards always have room (`app_habit_settings`). When it is reached, the page says so and keeps what was typed, and who has started keeps going.

## Notifications
For the iPhone app since version 2.3.0 (2026-12-27); `notification_settings.enabled` switches them off for everyone. Five kinds are on for people who allow notifications, and one more is off until somebody turns it on (the maintainer, 2026-12-27: the default stays quiet, but new followers are rare and good to know). A new one needs a reason why it helps the person, not us, and starts off; nudges are the exception, because a friend writes them (the maintainer, 2026-12-28).
- **Your week** (Sunday, 19:00 to 21:00 on the board's clock): only in Goal mode, and only when one press today still completes the week. Never on the day it is already done, or when the week is out of reach.
- **People you follow** (Sunday, 10:00 to 12:00): one message that names everyone who completed the week. A tap opens People. Nobody completed it: no message. Hidden and blocked people follow the rules of People.
- **Cheers** (from 8:00 to 21:30): somebody cheered you. Everyone in one message, at most one a day; cheers seen in the app aren't told again. See "Cheers".
- **A fresh start** (Monday, 9:00 to 11:00): once for each pause of 14 to 60 days. No answer: silence.
- **New followers** (from 8:00 to 21:30): everyone once, together in one message, at most one an hour. A tap opens the list of followers. On since migration `20261230100000`; who had saved choices before keeps them.
- **Nudges** (from 8:00 to 21:30, `notification_settings.nudges`): "Ava nudged you" with the message, and to whoever nudged "Sam did it" once that day is checked in, unless check-ins tell it already. Several within ten minutes come together. They light the screen, without a sound, also while AddOne is open. After a nudge "Your week" stays away that day. See "Nudges".
- **More, if you like**, off at first: **Check-ins** of people you follow, everyone once a day. From 8:00 to 21:30, everyone in one message, at most one an hour. It lights the screen, without a sound. This one and new followers also show while AddOne is open.
- With the first five: at most two a week from AddOne, and cheers and new followers on top. In the week of a fresh start, "People you follow" stays away. "Your week" goes quiet after two in a row that led to no press.
- They never announce a loss, a missed day or a broken streak, never show a habit's name (a lock screen is read by others), and never sell anything. No number on the app icon.
- The app asks once, on Home, as soon as somebody has a board or habit with a day on it: people who already use AddOne when they first open it with notifications, new people after their first check-in. After that it's only in Settings > General > Notifications, with a switch for each kind.
- A board that was offline tells nothing: AddOne doesn't guess about days it hasn't seen.

## Cheers
Built 2026-12-27; `notification_settings.cheers` switches them on or off for everyone. The old cheer, which played the sender's lights on the other board, is gone: it looked like a check-in (the maintainer).
- **What for:** only a check-in of today (the maintainer, 2026-12-31). A completed week alone can't be cheered: on its days without a check-in the button is grey. Nothing older either, also not from a notification or as "Cheer back" (the maintainer, 2026-12-27). A notification from another day cheers nobody, and one from today cheers only the day it told of; the Sunday message about completed weeks offers no cheer. When one person checked in, a tap opens that person's boards, with the check-in in front; for more people, or a completed week, it opens People (the maintainer, 2026-12-28). A cheer is for one board: somebody with two boards can be cheered on each, and only that board plays it (the maintainer, 2026-12-28). From a notification, as "Cheer back" and from app 2.5.0 a cheer is for the person: every board of theirs that shows the day plays it, and it counts for all of them. Only for people I follow, only what I can see of them, and never between people who blocked each other. No text and no counts for others: the person cheered sees who did it and how often, nobody else does.
- **As often as you like** (the maintainer, 2026-12-28, for now): the same check-in can be cheered again and again while it stands. Each tap plays at once in the app. Each person has five cheers for a board, the five squares of the plus on the Cheer button (the maintainer, 2026-12-28): a tap uses one and its square goes dim, one comes back every five minutes (the maintainer, 2026-12-30; a minute before, and still so in apps up to 2.10.0), the middle one first, and can be given right away. Five quick taps go out together, fewer about a second after the last. With none left the button is quiet: a tap does nothing, and it is no error. The server counts the same (`cheers_left`), also for older apps, whose extra cheers aren't counted. How many a check-in takes (`notification_settings.cheers_a_day`, empty: no limit), how long a board rests between two (`cheer_pause`, 4 seconds) and how fast one comes back (`cheer_back_every`) are values on the server, so the first rule, one a day and one play an hour, can come back without a new app. The phone still tells of cheers once a day. A cheer from a notification, "Cheer back" and apps before this one cheer once.
- **The button:** it stands on every board of somebody you follow, always in the same place (the maintainer, 2026-12-28). Its squares have their colors whenever there is something to cheer, also before the first cheer, never white (the maintainer, 2026-12-28). While that board has no check-in today, and its week isn't complete, it is grey, and a tap says when you can cheer; or it is a nudge, where one is possible. That is also so when a check-in I cheered is taken back (2026-12-29): the button is always about what stands now. Checked in again, the cheers of that day are back. There is no button on your own boards, for people you don't follow, and while cheers are off.
- **On Home, to give: "Friends this week"** (the maintainer, 2026-12-30, from an idea of a friend: it was hard to see who is doing how; replaces the line under the numbers and the sheet it opened): below my own board and its numbers, a list with a row for each habit of the people I follow: the face, the name and the habit (a friend's further habits stand under the first, and a thin line leads from the face to each: The maintainer chose it on 2026-12-30, because without it they looked lost), the seven days, the light for the goal, the count ("3 of 5", "Goal reached", or "2 days" without a goal) and the Cheer or Nudge button. Its first row shows before any scrolling. "Needs every day" is said only after a missed day and while the goal can still be reached. Whose week is about to be lost is on top, then who hasn't done today, then who can be cheered, then who had no lit day for two weeks; the order stands still while Home is open. Held for a moment, all rows lift, and people can be moved or taken off Home (see "Your own order" and "Who is on Home"). When the app opens, the friends of the last time stand there at once, for at most 3 days without a fresh answer; until it comes nobody can be cheered or nudged and nobody "needs every day", and with it the list is sorted once, with a short fade, and only when somebody would stand elsewhere. Eight people at first, the others with "Show all". A board that is away says "Board offline" there. A tap on a habit opens People at that board. Each view has one job: the list says whom to cheer or nudge, the card on People shows the whole board, the person's page has everything else.
- **On Home, received** (the maintainer, 2026-12-29): one bubble beside the date for nudges and cheers alike, a symbol and a number for each: how many nudges wait on this board, and how many people cheered it, or me, today. Every day starts at nothing, by the calendar of the phone, and the nudges leave with the check-in. Without any, the symbol is gray and has no number; the bubble is always there. A number changes softly when somebody cheers while the app is open. The bubble never stands with, or looks like, the list for giving (the maintainer, 2026-12-28).
- **"From friends"** (the maintainer, 2026-12-29: one list, not two): the bubble opens it, and it is the only place for what was received. Under Today, Yesterday, Last 7 days and Earlier, the newest first: a person's cheers are one line, however many, with how many and for what, and "Cheer back" where that is possible; each nudge is a line with its words, and Report and Block behind "…". Nudges stay there for 30 days (`get_nudge_history`), also after the check-in. It holds what came for all my boards; with several, each line names the habit. While it is empty it says what will stand there. An account without nudges reads nothing about them.
- **On the board:** a cheer is an incoming signal, so it runs to the light of the cheered day, in under three seconds. A comet in the friend's color flies into it, each time another way, like a firework (the maintainer, 2026-12-28): it starts on the edge of the board, never inside it: anywhere on the far side, or in the top or bottom row next to that side, and several at once each at their own place (the maintainer's drawing, 2026-12-28); it flies one smooth sweep, never straight, never back, without a corner or a stop, and bursts into sparks where it lands. The board is dimmed only while they fly. The app's own light leaves the button towards the day, between straight down (or up) and straight across, and does the same, faster or slower (`lib/cheer-way.ts`). For the check-in that completes a week it is the same (the maintainer, 2026-12-31; before, four lights built the AddOne plus). The app plays the same on Home for new cheers, also for a habit without a board; `lib/cheer-picture.ts` draws them, and the database draws the same. Art stops for it and goes on. The board plays it as a try-out of about ten seconds, mostly standing still, up to firmware 2.2.3; later firmware plays only the pictures, at once (`once`, migration `20270112100000`). A press in that time counts when today isn't done yet; when it is, it only ends the cheer, as with art. Each friend keeps one of four colors; the first four friends have one each.
- **Many friends:** everybody who cheered since the last show is in the next one together: at most fifteen lights, five of one friend, each friend's first before anybody's second (the maintainer, 2026-12-28: three people five times, or fifteen people once). From ten lights on it ends with a ring of all colors over part of the board, with fifteen over all of it. It never takes longer than one cheer. Who didn't fit in comes first in the next. Waiting cheers are looked at every ten seconds. A board that is cheered on and on gets five shows an hour as fast as it can, five more a minute apart, then one every five minutes; after forty in a day one every half hour, at most 100. Cheers and friends' check-ins play at any hour (the maintainer, 2026-12-28: no time limits until boards have sound; the switch for 10 PM to 7 AM stays on the server, off: `community_settings.flash_quiet_hours_enforced`). While a friend's check-in shows on the board, a cheer waits until it is over. Nothing plays on a board that is off: that waits for up to a day, then it stays in the app only.
- A board plays it only for people who follow that board, and only while "Play flashes on this board from people I follow" is on and that person isn't switched off. Boards need firmware 2.2.0; nothing has to be updated for it.

## Widgets of friends' nudges and cheers
Designed with the maintainer and approved 2026-12-28, for the app after 2.8. The Home Screen and Lock Screen widgets of the iPhone app show them for today only.
- **A nudge** fills today's open light with the friend's color; "Sam nudged you" (first name) takes the quiet line. Several: the newest friend's color, up to three small lights and "3 friends nudged". The message itself is not shown. It leaves with the check-in or the end of the day.
- **A cheer** leaves the done light as it is and draws a thin ring in the friend's color around it, with the AddOne plus and "Sam cheered you", until the day ends. The color is the one that friend has on the board.
- The Board style has no words. Clear and tinted widgets and the Lock Screen have no colors: a nudge is an outlined light with a small one inside, a cheer the words and a white plus. The Lock Screen ring stays as it is.
- **While the app is closed** a widget asks the server by itself: every two hours, or from iOS 26 on soon after a press, a nudge or a cheer and every three hours besides. iOS decides when, so it can come late or not at all; without an answer the widget shows what it has and says from when that is. `notification_settings.widgets` switches this off for everyone. A widget has its own key, which only reads what widgets show and ends with the sign-in.

## Nudges
Built 2026-12-28 (the maintainer's idea and yes), for the app after 2.7; `notification_settings.nudges` switches them on or off for everyone. On since app 2.9.0.
- **What for:** a friend who hasn't done today yet, from somebody who has: "I did mine. Your turn!" A nudge is a short message, and today's light on their board blinks.
- **When** (the maintainer, 2026-12-28, in place of "only when the week needs every day left, from Wednesday"): on any day, at any hour, while today is open there. Only whoever did theirs can nudge: today on one of their own boards is enough, and a complete week counts as done. Never a friend whose week is complete. A habit without a weekly goal can be nudged while today is open. Not for a board that had no day in two weeks. A board that is away can be nudged: its light starts when it is back, and the phone is told then, because a press there may not have reached us. An own check-in taken back later doesn't take back the nudge.
- **Who:** only people who follow each other (the maintainer, 2026-12-28), one nudge for each friend, board and day. Never between people who blocked each other. "Let friends nudge me" (Settings > General) turns them off. Only people whose app knows nudges can be nudged, and nobody whose account was hidden after reports can send one.
- **The message:** the friend's own words, up to 80 characters; ready-made ones fill the field. Friends write what they want, links too, because it is a private message (the maintainer, 2026-12-28); a link is plain text that can't be tapped. `notification_settings.nudge_filter` brings the word filter of People and the refusal of links back. Whoever receives it has **"Hide offensive words"** (Settings > General, on at first; the maintainer, 2026-12-28): a message with a word of People's list says "Message hidden" until a tap on "Show", and the phone says only who nudged. Senders aren't told. The person nudged can report it, with its words, or block. Nobody else reads it. Kept for 120 days.
- **To give** (the maintainer, 2026-12-28): the Nudge button stands in the place of the Cheer button; the two never meet, because one is for before the check-in and one for after. Home has both in "Friends this week". The message is written under their week, with today's light in it. After it the button's light slides along today's row on their board into today's place and pulses on there: its own movement, not the cheer's. In Home's list, where no board is near, the habit's line says the rest.
- **What became of it** (the maintainer, 2026-12-28): one round button, always as large, one light in the picture of the board, and the line that says "Not yet today". Look and tap follow the status; the button never moves, only the light on the board does.
  - Before: grey while I haven't done mine (a tap: the line says "Do yours first" for some seconds); ready, a filled button with my light (a tap opens the message). With their week complete it is a Cheer, grey until they check in today, and the line says "Week complete".
  - After: used, the same symbol very dim with a line around it, from the press until tomorrow, in exactly the color that stays on the picture of the board once a press stopped the light: used, not inactive (gray is only for "do yours first"). No look of its own for each state, and no check mark (the maintainer, 2026-12-28). Meanwhile the light on the picture of the board pulses dimmed until the nudge is on the real board (on its way, or the board is offline), then in its full color, as the real one does. The line adds a few words ("Not yet today · Nudge seen"), and a tap has it say when the nudge went out and "Again tomorrow", because it is one a day. A board that can't blink says only "Nudged". With the check-in the button turns into Cheer.
  - Only whoever nudged sees this. Nobody is told that their light is turned off or their message was reported: that reads as if nothing had happened.
  - In the app's picture of the board the stopped light stays, in the friend's color but very dim, until the check-in or the next day; for the owner on Home too. The board itself is dark there. A board that can't blink keeps the dimmed pulse.
- **Received:** in the bubble beside the date, with the symbol of a nudge and how many wait, until the check-in. It opens "From friends", where the words are. See "Cheers", "On Home, received".
- **On the board** (the maintainer, 2026-12-28): today's light pulses softly in the friend's color, over the board as it is: slowly for one friend, faster for each more (2.8, 1.5, 0.9 and 0.6 seconds from pulse to pulse, never three flashes a second), one friend's color after the other. It goes on until a press. That first press only stops it and doesn't record the day; the next one does. (A press in the first 1.5 seconds of the blinking records the day: it was meant before the nudge could be seen.) Stopped, it stays off that day unless another friend nudges. Without a press it goes on until the board's next day, also at night. It also ends when today is done in the app, when the week is complete, when nudges are turned off or the friend is blocked, with a new habit on the board, and when the board shows no friends' flashes. No hour of the day stops it. The board does this by itself (`settings.art_caps` 2, from firmware 2.3.0 on); a board that can't shows nothing, and the phone and Home still have the message. Home shows the light as long as the board says that it blinks; for a habit without a board, or with one that can't, about ten seconds for each new nudge. Friends whose flashes the owner turned off have their message on Home, but no light there or on the board. A habit without a board doesn't blink for others in People, only for whoever nudged it.
- **Your color** (the maintainer, 2026-12-28): in Profile, for nudges and cheers alike. Automatic, the default, gives each friend one of four that few others have on that board. Or one of six ready ones, or any with the picker: one that is dark, or looks like a done day, a reached goal or a missed week, moves to the nearest that doesn't, and the board on the page shows the result. Two friends can have the same. What was sent keeps its color; apps from before this show the automatic one.
- **For friends** (the maintainer, 2026-12-28): whoever nudged that board, and people who follow each other with its owner, see its picture in People blink as the real one does, in everyone's colors and at its pace, until the press, the check-in or the next day; for a board that can't blink, without the press. Whoever nudged sees their own light dimmed until it is there. Only the light: who else nudged, and what they wrote, stays with the owner. A light the owner turned off shows only to its sender.

## Future Domain And Branding
- Reserved production domain: `justadd.one`.
- This domain is not required for current staging/dev auth.
- Planned future use:
  - marketing/site URL
  - branded auth landing pages if needed
  - branded sender identities such as `support@justadd.one`
  - future production Supabase URL configuration

## Nearby Local Mode
- Local nearby mode exists only for `setup` and `Wi-Fi recovery`.
- Local nearby mode is not a second full everyday control system and is not used for ongoing settings/history editing in first-user v1.
- Local nearby transport is `temporary AP mode`, not LAN discovery. From R5 a USB cable to the setup web page is a second local transport (see "Setup and recovery from R5").
- Customer-facing device QR in v1 is `generic`, pointing to `justadd.one/start`.
- The generic QR is for setup instructions and app/web handoff, not for encoding a unique public claim identifier.
- Each device still has an internal `hardware_uid` and device-local secret material for manufacturing, claim, and support flows.
- `hardware_uid` is not a normal user-facing onboarding field.
- AP starts on:
  - first boot
  - pending-claim recovery bootstrap
- explicit recovery request from the app while the device is still online
- holding the main button for `5 seconds`
- Wi-Fi recovery reuses the same temporary AP + short-lived session contract as onboarding.
- Wi-Fi recovery does not transfer ownership or factory-reset the device; it only reprovisions network access for the current owner.
- First-user v1 stores one active Wi-Fi profile only. Rejoining Wi-Fi replaces the previous credentials instead of keeping a saved multi-network list. From R5 firmware the new network replaces the old one only after the claim made over it succeeds.
- Wi-Fi recovery can be started either:
  - from the app while the device is still online
  - by holding the main button for `5 seconds` while the device is already running. The app says so as the first step of "Reset Wi-Fi settings" ("Reconnect your board" after a factory reset). Before that, the sheet behind "Offline" tells the owner to check the Wi-Fi and to replug the board
- A boot-time hold of 5 to 10 s also opens Wi-Fi recovery; 10 s or more is the factory reset (timings above).
- Cloud failure alone must never trigger AP mode.
- AP should time out after about `10 minutes idle`. From R5 firmware a hotspot on a board that is set up closes after 5 minutes with nobody using it; one the owner opened (button or app) never closed by itself up to firmware 2.2.0, and closes after 10 minutes without a phone from 2.2.1.
- The owner can cancel Wi-Fi recovery with one short press of the button (from firmware 2.2.1; not while a code shows or a new network is being tried). The board goes back to its saved Wi-Fi; the press is not a check-in.
- First-user v1 requires Wi-Fi during first setup.
- After onboarding, the device itself must continue working locally even if Wi-Fi is later lost.
- After onboarding, a provisioned device with valid RTC time must boot straight into normal tracking even if Wi-Fi is unavailable.
- After onboarding, a provisioned device with invalid RTC/system time must boot into a dedicated `TimeInvalid` safety state instead of guessing the board.
- After onboarding, losing Wi-Fi alone must not auto-enter Wi-Fi recovery; recovery should start only from an explicit user or app-triggered action.

## Onboarding Contract
- Devices may be pre-registered during manufacturing / firmware flashing.
- Factory flow can run QA checks such as:
  - LED matrix test
  - RTC / timekeeping check
  - ambient sensor check
  - button check
  - firmware version verification
- Devices are factory-reset before shipping so the customer receives an unprovisioned unit.
- The v1 customer onboarding flow is:
  1. scan the printed QR or open `justadd.one/start`
  2. sign in to the app
  3. power the device and join its temporary `AddOne-XXXX` Wi-Fi access point
  4. app scans nearby Wi-Fi networks through the device AP and lets the user choose a network or enter a hidden SSID manually
  5. app sends Wi-Fi credentials and a one-time claim token to the device over AP
  6. device joins home Wi-Fi and connects to cloud
  7. backend binds the device to the signed-in user when the device redeems the claim
  8. app confirms ownership and collects onboarding settings:
     - weekly target
     - timezone from phone by default, with an explicit fallback to a fixed UTC offset when the phone's regional timezone is valid but not yet in the beta device list
     - palette
  9. app lands on the board
- v1 does **not** rely on LAN discovery as the primary claim or onboarding mechanism.
- LAN discovery can exist later as a support or nearby-maintenance convenience, but not as the first-boot dependency.
- The first AP step should collect only what is necessary to get the device online.
- Defaults:
  - timezone from phone during onboarding when the phone timezone is in the beta-supported device list
  - otherwise use the phone's current fixed UTC offset and explain that it will not auto-adjust for daylight saving time until broader regional support ships
  - reset time = midnight
  - brightness = steady and low (25%, the maintainer, 2026-12-22); auto-adjust is off, because it needs the optional light sensor. Boards in use before firmware 2.0.0 keep their setting

## Setup and recovery from R5

Status: built and reviewed on the R5 branch, **not released**. Nothing here has run on a real board or phone. "R5 firmware" and "R5 app" mean the first releases that carry it; the firmware is `2.0.0` (dev and beta builds `2.0.0-beta.25`); the app number is not decided yet (after `1.0.2`). Until those ship, boards and the v1.0.2 app behave as the sections above describe. Details: `Docs/plans/r5-browser-setup-design.md` and the two contract docs.

Two ways to set up a board:
- **USB, from the setup web page** at `justadd.one/setup` (Chrome, Edge or Firefox 151+ on a computer). The page first asks: with the app (an account), or without an account. It then installs or updates the firmware. With an account it signs in with an email code (before the cable), takes the Wi-Fi name and password, links the board to the account, and sends the setup over the cable. The cable is the proof of holding the board; no code, no button press. The Wi-Fi password goes only to the board.
- **Phone hotspot, with the R5 app.** The board shows 5 digits on its LEDs; the app shows 5 digits and asks "Does the board show 12345?". The person taps **They match**, then presses the board's button **once**, only when the app says so. The Wi-Fi details then travel encrypted. "They don't match" stops, and the app suggests USB.

Button rules in setup (R5 firmware):
- A short press in setup only confirms the digits currently on the LEDs. It is ignored when no digits are shown, in the first 2 s after they appear, and if held longer than 1.5 s. It never toggles today's habit.
- A 5 s hold while the setup hotspot is already open does nothing.
- To try pairing again, the app says "Unplug the board, plug it back in". A power-on (or the reset button) re-arms pairing; so do the 5 s hold from tracking that opens Wi-Fi recovery and the app's recovery command. Each re-arm allows 3 pairing tries.

Wi-Fi and connection (R5 firmware):
- A new network is kept only after the board joined it and the claim succeeded. Until then the board keeps the old one, and goes back to it after 3 refused passwords, a final claim refusal or 20 minutes (counted across reboots).
- A board that loses Wi-Fi in tracking tries three times quickly, then every 2 minutes, for ever. It never opens the hotspot by itself.
- Shipped firmware stops trying after its third failed reconnect, so after a router outage of more than about a minute a board can stay offline until it is power-cycled (read from code, not yet seen on a board).

Factory reset and wipe (firmware with board identity, R2, and later): hold the button from power-on.
- Let go before 10 s: as shipped (3 to 5 s bench QA, 5 to 10 s Wi-Fi recovery).
- Let go between 10 and 15 s: factory reset. Wi-Fi, account link, settings and the days on the board are cleared; the board keeps its ID.
- Let go between 15 and 45 s, then press and hold 3 s within 10 s: full wipe, including the ID; the board comes back as a new board. Anything else ends in a factory reset.
- In R5 firmware the board's own reboot after a factory reset started by this hold or by the owner's app is armed for pairing once, so the R5 app can set it up without a replug.

Old app v1.0.2:
- On shipped firmware: unchanged. Setup and Wi-Fi recovery over the hotspot work as before, with the Wi-Fi password sent unencrypted on the board's hotspot.
- On R5 firmware, a board that is set up: Wi-Fi change still works (unencrypted, as before), and the old network is kept until the claim succeeds.
- On R5 firmware, a board that is not set up (new, factory reset or removed): refused. The app shows "This board needs the latest AddOne app, or set it up from the web page over USB."
- The R5 app never sends the Wi-Fi password unencrypted to a board that offers pairing, and never for a new setup. For a Wi-Fi change on an owned board with old firmware it warns first and asks to continue.

## App Structure
- Main screen is the active device board.
- Main screen is `board-first`, with one primary action button below the board.
- Header contains:
  - `AddOne` wordmark
  - app/account settings entry
- The device `name` is treated as the visible habit name in first-user v1 and appears above the board.
- Sync status is shown quietly as a small board-corner status indicator, not as a large header badge.
- `History edit` belongs to the main habit surface and uses one explicit `Draft + Save` flow.
- Device-specific actions such as history and device settings belong near the board for the current device.
- `Settings` has two parts with a switch on top (the maintainer, 2026-12-27): the board, by its habit's name, and `General`.
  - The board's part holds only what changes that board: `Habit` (routine, new habit, bringing a habit over), `Look` (colors and brightness, case color, animations and art), `Board` (firmware, Wi‑Fi) and removing it. `History` stands in `Habit` too: Home opens it with a tap on the board and has no button for it on a phone (the maintainer, 2026-12-28).
  - `General` holds what is about no single board: adding a board and `Your boards`, notifications and emails, what is set for this iPhone, support, versions and the legal pages.
  - With several boards, the name in the switch opens the list of them (the maintainer, 2026-12-27). A long name is cut there and whole in the list.
  - `Case color` is the color a board was printed in, for each board on its own (the maintainer, 2026-12-27). It changes only the drawn board, so it saves at once and nothing goes to the board. Any color works; six are one tap away. It is kept in the account, and shows on Home, in the Board widget and to everyone who sees the board.
  - The gear on Home opens the board that is on screen. The gear on Profile opens `General` alone, also without a board.
- `Profile` is the person (the maintainer, 2026-12-31): photo, name, @username and the days done with all habits together, "Edit name", "Invite a friend" (the link to their own page, through the phone's share sheet; a browser copies it), "How others see you" (their own page, with the boards everyone sees), their color, blocked people once there are any, email, signing out and deleting the account. A tap on the photo changes it, and it is saved at once. Each thing has one place. Who sees a board is in the settings of that board, under its habit, because every board has its own answer (the maintainer asked, 2026-12-29; before it was here, for every board). What friends sent is behind the bubble on Home.
- Settings use focused `Draft + Apply` sections:
  - Habit
  - Time
  - Display
  - Device
- Advanced/dev tools are hidden behind a deliberate gesture.

## UI Direction
- Mood is `black-glass minimal`.
- Layout is `board hero + one bottom action`.
- Motion is `subtle and weighted`.
- Typography is `Rubik` (`constants/theme.ts`).
- App shell remains visually fixed.
- Only the board/reward pixels are user-customizable.
- Floating decorative background circles are out; the shell should stay restrained and let the board carry the visual emphasis.

## App Shell Tokens
- `bg.base`: `#070707`
- `bg.surface`: `#101010`
- `bg.elevated`: `#171717`
- `stroke.subtle`: `#232323`
- `text.primary`: `#F2EEE6`
- `text.secondary`: `#B2ACA2`
- `text.tertiary`: `#7B766E`
- `accent.amber`: `#C7904A`
- `status.errorMuted`: `#8F4E46`
- `overlay.scrim`: `rgba(0,0,0,0.45)`

## Board And Reward Color Model
- Default day color: `#FFFFFF`
- Default week success: `#4DFF00`
- Default week fail: `#FF2D00`
- Default socket: `#141414`
- Default socket edge: `#1F1F1F`
- Consumer-facing presets: `Classic`, `Amber`, `Ice`, `Geek`
- Device-side colors are customizable.
- App shell colors are not themeable in v1.

## Implementation Stack
- `Expo`
- `Expo Router`
- `NativeWind`
- `react-native-reusables` style approach via open-code primitives
- `@gorhom/bottom-sheet`
- `react-native-reanimated`
- `TanStack Query`
- `Zustand`

## Guardrails
- Do not add a full app theming engine in v1.
- Do not use a web-first shadcn kit directly.
- Do not build a generic dashboard/card-heavy productivity UI.
- Do not introduce Skia/canvas rendering in v1.
- Reuse the same shell, grid, sheet, and button vocabulary across the app.

## Legacy Device Policy
- Existing prototype devices are outside launch scope by default.
- AddOne v1 is for new devices first.
- Legacy migration is optional, selective, and non-blocking.
- If migration happens later, only migrated units appear in the AddOne app.
- Planned migration shape remains:
  - bridge firmware first
  - final AddOne firmware second

## Current Implementation Status
- Expo app scaffold exists in this repo.
- Board-first home screen exists.
- The active device `name` is now the visible habit name above the board.
- Device settings are separated from account/session info.
- History correction now uses `Draft + Save`; the currently surfaced flow is the inline board editor opened from device settings, while the older dedicated `/history` route still exists in code.
- Onboarding exists as a real AP + claim flow, and recovery reuses that contract as a real `Rejoin Wi-Fi` flow.
- Onboarding and Wi-Fi recovery now present as guided step flows rather than long conditional pages.
- Onboarding now has a real cloud-side claim-session flow.
- The app now builds the exact AP provisioning payload, probes the configured local AP endpoints, and can send the provisioning payload to firmware.
- Settings are now grouped around the current device and use `Draft + Apply`.
- Real Supabase auth now exists with `demo mode` fallback.
- Initial Supabase schema and migration foundation now exist locally under [supabase/migrations/20260308113000_init_addone_schema.sql](../supabase/migrations/20260308113000_init_addone_schema.sql).
- Real device/account data reads and onboarding-session queries now exist against staging.
- Cloud mode now drives the main board from live device/account data, while demo mode remains as a deliberate mock fallback.
- The app now invalidates live board/share queries from Supabase realtime changes so firmware-originated updates can surface without manual refresh.
- `device_runtime_snapshots` are now in Supabase realtime publication, with only a light self-heal refetch kept in the app as backup. People reads again every 5 minutes for that. For each board the app reads the newest 3 snapshots, and all of them only when the one named by the device row is not among those.
- Followers can't listen to a board's rows. When something changes that is on its card, such as a check-in, the database tells the open apps of the people who follow it (one private channel for each person, `user:<id>`; the message names only the board), and the app reads the card as always. A cheer or a nudge is told to the person it is for. A lost message costs nothing: People still reads every 20 seconds and Home every minute. Limits: 20 messages a minute for each board, the newest 80 followers, and in the app one read a second, after 60 in an hour one every 20 seconds.
- `People` shows other people's boards read-only (see above). The released app (1.0.x) still uses share codes.
- Device cloud sync RPCs for claim redemption, heartbeat, command pull/ack, runtime snapshot upload, runtime refresh request, history draft apply, and live settings apply now exist in staging schema.
- The app now applies optimistic board/history updates immediately for cloud-backed actions.
- The current rebuild direction is `device-authoritative runtime state`: app requests live intents or drafts, and the cloud mirror catches up from device-confirmed apply or runtime snapshots.
- Operational lesson now locked:
  - runtime feels reliable only when the app reads from the latest device-confirmed snapshot, not from mixed command status, derived rows, and local shadow state at the same time
- The app runtime board now reads from `device_runtime_snapshots`; `device_day_states` remains derived compatibility data only.
- Wi-Fi recovery is now a real AP reprovisioning flow from the app, not just a placeholder screen.
- A clean `firmware v2` workspace now exists in this repo; the prototype firmware is now reference-only.
- Firmware v2 now exposes the AP provisioning endpoint layer and persists pending onboarding claim context locally.
- Firmware v2 now includes claim redemption, heartbeat, command pull/ack, runtime revision tracking, and snapshot-based cloud healing against the AddOne cloud RPC contract.
- Firmware v2 now includes the first real AddOne behavior layer: single-button local toggling, 21-week board persistence, RTC/NTP-backed time service, and LED board rendering.
- Firmware v2 now includes minimal settings sync application, palette preset handling, and ambient-light-driven brightness.
- Firmware v2 now runs network sync in a background task so local button handling and board rendering stay off the blocking cloud path.
- Firmware v2 now persists a `ready for tracking` marker so previously provisioned devices can boot directly into offline tracking.
- Firmware v2 now distinguishes `SetupRecovery` from `TimeInvalid` so broken time does not silently mutate history.
- Firmware v2 now performs background Wi-Fi reconnect with capped retries instead of automatically stealing the board with AP mode.
- A dedicated MQTT-based realtime transport contract and gateway scaffold now exist for low-latency online device delivery, with polling retained only as fallback.
- The realtime gateway now handles both directions:
  - `Supabase queued commands -> MQTT`
  - `MQTT ack / presence / day-state / runtime snapshots -> Supabase RPCs`
- The runtime cleanup pass removed the old user-facing `queued` state, command-row polling waits, and `device_day_states` live invalidation from the app runtime path.
- The app runtime board now projects stale snapshots onto the current logical day and guards today toggles so a stale post-reset snapshot cannot clear yesterday by mistake.

## Known Gaps
- App navigation still needs a first-user beta cleanup pass:
  - reconcile the leftover dedicated `/history` route with the currently surfaced inline board editor so the shipped UX and docs match
- Onboarding and recovery now use the device-side Wi-Fi scan list with hidden-network manual fallback, but they still need continued polish against real devices and real routers.
- Nearby AP maintenance currently covers setup and Wi-Fi recovery only, which is the intended first-user v1 scope.
- The app shell still exposes placeholder non-final surfaces, especially the visible `Friends` tab, and those should be turned into real product flow before first-user beta ships.
- Rewards and reminders are still out of scope for first-user v1 unless we explicitly bring them in. Several boards per account (up to 5) are in scope since 2026-12-13.

## Canonical Next Steps
1. Lock the first-user beta surface:
   - define the first-user beta `Friends` / sharing scope
   - replace the current `Friends` placeholder UI with the intended product flow
   - keep the first-beta social layer intentionally narrow and explicitly defer activity feed, reactions, comments, and shared-goal challenges unless reprioritized
   - choose one history-editing entry path and remove the stale alternative from the shipped surface
   - keep rewards and reminders hidden unless explicitly brought into scope (several boards per account is in scope since 2026-12-13)
2. Revalidate the current runtime path on real hardware as a locked baseline:
   - board parity
   - local button reliability
   - app today toggle latency
   - history `Draft + Save`
   - settings `Draft + Apply`
   - offline/reconnect snapshot healing
3. Polish onboarding and recovery against real devices and real routers:
   - calmer copy
   - stronger pending/error states
   - real-world Wi-Fi validation
