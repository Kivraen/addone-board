# Security

If you find a security problem in AddOne (the firmware, the setup page, the app, the backend or the gateway), please tell us privately first. Do not open a public issue.

**[Report it privately on GitHub](../../security/advisories/new).** Only you and the maintainers can see the report. You need a GitHub account.

Please include:

- what you found and where (file, screen or address),
- the steps to reproduce it,
- what someone could do with it.

This is a hobby project, so an answer or a fix can take a while. If you have a fix yourself, include it in the report. You will be credited if you want.

Please do not access other people's boards or accounts, change data that is not yours, or run tests that slow the service down for others.

## What a board sends, and where

This is all of it, for firmware 2.4.2. You can check each line in the file named, or ask a coding agent to do it.

| When | Where | What | Code |
| --- | --- | --- | --- |
| It has a home Wi-Fi, with or without an account | `pool.ntp.org`, `time.nist.gov`, `time.google.com` | A question for the time, nothing about you | `firmware/src/time_service.cpp` |
| It is in an account, or is joining one | The AddOne server, `ndaxtojifxnvigelapon.supabase.co`, over HTTPS | Its ID and key, firmware version and free storage; the days and settings; that a command arrived; how an update went; that the board was cleared; a message for followers' boards when you mark a day | `firmware/src/cloud_client.cpp` |
| It is in an account | The AddOne message server, port 8883, encrypted. It has no name of its own: the bare number at `kMqttBrokerHost` in `cloud_config.public.h` is this server | The same days and settings, faster, and the changes you make in the app coming back. The board checks the server's certificate | `firmware/src/realtime_client.cpp` |
| An update starts: by itself, or because you tapped Install in the app | The address our server names, normally the server itself | It downloads the new firmware. A board in an account asks about once an hour whether there is one | `firmware/src/ota_client.cpp` |

The addresses are in `firmware/include/cloud_config.public.h`. The board never sends the name or password of your Wi-Fi to our servers. It uses them only to join your Wi-Fi. A board without an account sends nothing but the question for the time. As with any connection, the servers see your internet address.

**Updates over the internet are signed, in the official builds from 2.2.1 on.** A board with one of them refuses a file that this project did not sign, even if it comes from our server. The check is in `firmware/src/ota_signature.h` and `ota_client.cpp`, and the public keys are in `firmware/include/release_keys.h`. Older boards don't check a signature. Files you install yourself, over USB or over the board's own Wi-Fi, are not checked, so that you can install your own.

## With an account

A board you add to an account sends its state to the AddOne server over an encrypted connection, so the app can show it.

- **What is stored:** your email address, the name and photo you choose, the habit and its settings, your time zone, the days and the time of changes, who follows whom, cheers and nudges (for 120 days), and the board's ID and firmware version. If you send "Report a problem" in the app, your text and a few technical details are kept for up to 180 days. The [privacy policy](https://justadd.one/privacy) says more.
- **Other people can see your board** unless you hide it. [Who sees what](#who-sees-your-board) is below.
- **The board proves who it is** with a key it made itself. When it joins, it gives our server a copy over the encrypted connection, so the server can recognise it. Someone who has the board and reads its chip can copy the key too.
- **You can delete the account** in the app: Profile, then Delete account (in version 2.3.0 and older under Support). If you can't sign in, see https://justadd.one/account-deletion/. **That also clears its boards:** habit, days and settings are gone, and each board starts like new. A board that is offline is cleared when it connects again.
- **Don't want any of this?** Set the board up without an account. Then it sends nothing about you or your days.
- **Updates.** A board in an account gets AddOne updates over the internet, from our server. From firmware 2.2.1 on they can install by themselves. To decide each time yourself, turn off **Automatic updates** in the app, in the board's settings under Firmware. From 2.2.1, the official firmware takes only files with this project's signature, and the key for that is not on the server. A firmware you changed yourself refuses our updates when its version ends in something like `-mine.1` ([how](firmware/DEVELOPING.md)).

## Who sees your board

This is for boards in an account.

- **You choose whether everyone who is signed in to AddOne sees your board.** The setup page and the app from version 2.5.0 on ask at the end of setup, and nothing is shown before you say yes. In older app versions your first board is shown from the start: the setup says so and shows or asks for your name. Leave the name empty, and the board stays hidden. Boards you add later follow the same choice. A shown board leaves the list after 21 weeks without a check-in.
- **What they see:** your name, username and photo, the habit's name, the goal and colours, the lights with their dates, and roughly when the board was last active. They don't see your email address, your time zone or anything about your Wi-Fi. Pick a habit name you don't mind others reading.
- **You can hide each board** in its settings (in app version 2.7 and older, in Profile). Then only people who already follow it and people you follow can see it. You can remove a follower, or block someone.
- **When you follow someone, even just one of their boards, they can see your boards too**, also the hidden ones, until you stop following them. The app tells you before you do it.
- **Nudges** (from app version 2.9.0 on): people who follow each other can send each other a short message. Our server keeps it for 120 days, or until either account is deleted. We read it only if the person who got it reports it; it then stays with the report. To get none, turn off "Let friends nudge me" in Settings, General. People who follow each other also see when the other's board is offline.
- **Had a board before this existed?** It stays hidden until you say yes in the app. Friends you connected with by a share code keep seeing what they saw before, which includes some technical details of the board.

## The board's own Wi-Fi

This is for boards without an account. A board in an account takes only a new home Wi-Fi this way, from the app, after a code and a button press.

You can change a finished board without a cable: hold its button for 5 seconds, join its Wi-Fi and open `http://192.168.4.1`. It helps to know what this does and does not protect.

- **The Wi-Fi has no password.** It is on when a board is new, and after someone holds the button. It closes after a save, after a second hold, after 5 minutes with nobody connected, or after 30 minutes at most unless a firmware file is being sent.
- **While it is on, anyone nearby can read and change the habit, the goal, the day start, the time zone and the clock.** They can also see the name of your home Wi-Fi and make the board forget it, which disconnects every phone. A date that would lose recorded days is refused until someone saves it a second time, but anyone nearby can do that too.
- **Nobody can install firmware without pressing the button.** The board first shows a 5-digit code that must match the one on the page. If the codes differ, do not press.
- **A firmware file you install yourself is not checked for our signature**, neither on this page nor over USB, so that you can install your own. The board refuses files that are damaged, older or made for something else. It cannot recognise a harmful file made to look like AddOne. Take firmware only from this project's Releases page.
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
- **A fake copy of your Wi-Fi without a password doesn't work.** From 2.2.1, a board that knows your Wi-Fi with a password doesn't join a network of the same name without one. Routers that only offer the old WEP stop working too.
- **Without an account, the board asks public time servers for the time, and nothing else** (`pool.ntp.org`, `time.nist.gov` and `time.google.com`). It sends nothing about you or your days.
- **Do not open the board to the internet**, for example with port forwarding on your router. It was not made for that.
