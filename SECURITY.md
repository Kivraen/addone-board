# Security

If you find a security problem in AddOne (the firmware, the setup page, the app, the backend or the gateway), please tell us privately first. Do not open a public issue.

**[Report it privately on GitHub](../../security/advisories/new).** Only you and the maintainers can see the report. You need a GitHub account.

Please include:

- what you found and where (file, screen or address),
- the steps to reproduce it,
- what someone could do with it.

This is a hobby project, so an answer or a fix can take a while. If you have a fix yourself, include it in the report. You will be credited if you want.

Please do not access other people's boards or accounts, change data that is not yours, or run tests that slow the service down for others.

## With an account

A board you add to an account sends its state to the AddOne server over an encrypted connection, so the app can show it.

- **What is stored:** your email address, the name and photo you choose, the habit and its settings, your time zone, the days and the time of changes, who follows whom, and the board's ID and firmware version. If you send "Report a problem" in the app, your text and a few technical details are kept for up to 180 days. The [privacy policy](https://justadd.one/privacy) says more.
- **Other people can see your board** unless you hide it. [Who sees what](#who-sees-your-board) is below.
- **The board proves who it is** with a key it made itself. When it joins, it gives our server a copy over the encrypted connection, so the server can recognise it. Someone who has the board and reads its chip can copy the key too.
- **You can delete the account** in the app or at https://justadd.one/account-deletion. **That also clears its boards:** habit, days and settings are gone, and each board starts like new. A board that is offline is cleared when it connects again.
- **Don't want any of this?** Set the board up without an account. Then it sends nothing about you or your days.
- **Updates.** A board in an account can get an AddOne update over the internet, from our server. A firmware you changed yourself refuses our updates when its version ends in something like `-mine.1` ([how](firmware/DEVELOPING.md)).

## Who sees your board

This is for boards in an account.

- **Your first board is shown to everyone who is signed in to AddOne**, once it has its first lit day. It leaves the list after 21 quiet weeks. The setup says so and asks for your name. Leave the name empty, and the board stays hidden. Boards you add later follow the same choice.
- **What they see:** your name, username and photo, the habit's name, the goal and colours, the lights with their dates, and roughly when the board was last active. They don't see your email address, your time zone or anything about your Wi-Fi. Pick a habit name you don't mind others reading.
- **You can hide each board** in its settings. Then only people who already follow it and people you follow can see it. You can remove a follower, or block someone.
- **When you follow someone, they can see your boards too**, also the hidden ones, until you stop following them. The app tells you before you do it.
- **Had a board before this existed?** It stays hidden until you say yes in the app. Friends you connected with by a share code keep seeing what they saw before, which includes some technical details of the board.

## The board's own Wi-Fi

This is for boards without an account. A board in an account takes only a new home Wi-Fi this way, from the app, after a code and a button press.

You can change a finished board without a cable: hold its button for 5 seconds, join its Wi-Fi and open `http://192.168.4.1`. It helps to know what this does and does not protect.

- **The Wi-Fi has no password.** It is on when a board is new, and after someone holds the button. It closes after a save, after a second hold, after 5 minutes with nobody connected, or after 30 minutes at most unless a firmware file is being sent.
- **While it is on, anyone nearby can read and change the habit, the goal, the day start, the time zone and the clock.** They can also see the name of your home Wi-Fi and make the board forget it, which disconnects every phone. A date that would lose recorded days is refused until someone saves it a second time, but anyone nearby can do that too.
- **Nobody can install firmware without pressing the button.** The board first shows a 5-digit code that must match the one on the page. If the codes differ, do not press.
- **Firmware files are not signed.** The board refuses files that are damaged, older or made for something else. It cannot recognise a harmful file made to look like AddOne. Take firmware only from this project's Releases page.
- **Someone could set up a fake Wi-Fi with the same name** and show their own page, which could also ask for your home Wi-Fi password. If that worries you, give the board your Wi-Fi over USB instead.

A new version has to run for 30 seconds, or the board goes back to the old one.

## On your home Wi-Fi

This is also for boards without an account, and it is optional. A board that has joined shows its page at `http://addone-xxxx.local` to everyone on the same Wi-Fi.

- **You need to see the board, or its setup screen, to get in.** The board shows a 5-digit code on its lights, and a browser that types it stays connected. A code lasts 2 minutes and 3 tries. After missed codes the wait gets longer, and after ten in a row the board shows none until someone holds its button for 5 seconds. It remembers eight browsers.
- **The QR code at the end of the setup is a key.** Anyone who scans or photographs it and is on the same Wi-Fi can change days, habit and lights. It keeps working until you choose "Disconnect the other browsers" on the board's page, make the board forget the Wi-Fi, clear the board, or eight newer browsers have connected. Do not share a picture of that screen.
- **The address in a connected browser holds the same kind of key.** Do not share that link, or a picture that shows the whole address, with someone on your Wi-Fi.
- **The page is plain `http`, not `https`.** Someone already on your Wi-Fi who records its traffic could copy a browser's key, and then change days, habit and lights.
- **Firmware is never taken over the home Wi-Fi.** That works only over USB, or on the board's own Wi-Fi with a press of the button.
- **The board stores your Wi-Fi password readable.** Over its own Wi-Fi the password arrives encrypted, over the USB cable it does not. Someone who has the board and a USB cable can read it from the chip. [Clear the board](hardware/README.md#start-over-with-a-new-habit) before you give it away: that erases the password and every connected browser.
- **Without an account, the board asks public time servers for the time, and nothing else** (`pool.ntp.org`, `time.nist.gov` and `time.google.com`). It sends nothing about you or your days.
- **Do not open the board to the internet**, for example with port forwarding on your router. It was not made for that.
