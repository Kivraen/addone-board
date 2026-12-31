# Run your own AddOne server

You do not need this to use AddOne. A board you build works with the app on the project's own server, and it works without any server too. Run your own if you want full control, or want to change how things work.

**This guide has not been followed from start to finish on a fresh server yet.** The steps come from the code and from how the project's own server is set up. If one is wrong, please open an issue. You should be comfortable with a command line.

## What you need

| Part | Needed? | What it does |
| --- | --- | --- |
| A [Supabase](https://supabase.com) project | Yes | Accounts, database and photos |
| The setup page | Yes | Installs your firmware and links a board to an account |
| Your own firmware build | Yes | A board only talks to the server it was built for |
| Your own app build | Only for the app | The App Store app only talks to the project's own server |
| MQTT broker and gateway | No | Makes app changes reach boards instantly. Without it, boards ask the server for changes from time to time, so they arrive later |

Also install Node 22 (22.13 or newer) or Node 24 (24.3 or newer), [PlatformIO](https://platformio.org/install/cli) and git.

## 1. Database

Create a Supabase project, then from this repository:

```sh
npm ci
npx supabase login
npx supabase link --project-ref <your-project-id>
npx supabase db push
```

This creates all tables, rules and daily clean-up jobs. The rules decide who may see each board, so do not edit tables by hand afterwards.

## 2. Sign-in email

People sign in with a six-digit code. Supabase sends a link by default, so in your project's dashboard, under Authentication, edit both the **Magic Link** and **Confirm signup** email templates so that they contain:

```html
<p>Your AddOne code is {{ .Token }}</p>
```

Set the code length to 6. Supabase's built-in mail is limited to a few messages an hour and is meant for testing. Add your own mail service (SMTP) if more than you will use it.

The functions in `supabase/functions/` send newsletters and surveys for the project's own server. Leave them out.

## 3. Firmware

`firmware/include/cloud_config.public.h` holds the address of the project's own server. Replace it with the example and fill in yours:

```sh
cp firmware/include/cloud_config.public.example.h firmware/include/cloud_config.public.h
```

Fill it in:

- `kSupabaseProjectUrl` and `kSupabaseAnonKey`: your project's address and its public key: the **publishable** key (`sb_publishable_...`), or the older **anon** key (starts with `eyJ`). Supabase plans to end the older keys in early 2027, so take the publishable one. Never use a secret key (`sb_secret_...`) or the service-role key: anyone can read what is inside a firmware file.
- `kSupabaseRootCaPem`: leave it as it is. It already trusts the certificate authorities Supabase uses.
- `kMqttBrokerHost`: set it to `""` unless you run a broker (step 6).

In `firmware/include/release_keys.h`, set both keys to `""`, which switches the signature check off, or to your own from `node tools/firmware-release/sign.mjs new-key <file>`. Save that file outside the repository and keep it private: whoever has it can sign updates for your boards. With our keys in place, your boards take updates from your server only when they are signed by this project.

Then build it and pack it for the setup page:

```sh
(cd firmware && pio run -e addone-esp32dev-public)
node tools/firmware-release/make-web-release.mjs \
  --build-dir firmware/.pio/build/addone-esp32dev-public \
  --boot-app0 ~/.platformio/packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin \
  --version 2.4.1 --out web-release/2.4.1
node tools/firmware-release/make-web-release.mjs point-latest \
  --firmware-dir web-release --version 2.4.1
```

Use the version set for `addone-esp32dev-public` in `firmware/platformio.ini`.

## 4. Setup page

Put your project's address and the same public key in `web/setup/setup-config.json`, then:

```sh
node web/setup/build.mjs
cp -R web-release web/setup/dist/firmware
node web/setup/serve.mjs
```

**A finished board must be off its power supply before USB goes in.** Pull the 5 V supply out of the wall. The other plugs stay on. Don't run a finished board from a computer's USB port at full brightness. The [build guide](../hardware/README.md) explains why. This goes for every time you plug a board in below, also for updates and for reading its log.

Open `http://localhost:5174` in Chrome or Edge, plug in a board and follow the steps. That is enough for a home server. To let others use it, put `web/setup/dist/` on any static web host with HTTPS, and send the same headers as `web/setup/serve.mjs`.

## 5. App

```sh
cp .env.development.example .env
```

Fill in `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. Delete the Sentry lines unless you use those services. Run `npm run web` for the browser version, or `npm run ios` on a Mac with Xcode. To install it on a phone for longer, change the bundle identifiers in `app.config.js` to your own and sign it with your own Apple account.

Notifications are off in your own database, and the app then doesn't mention them. They need a paid Apple developer account, your own Apple push key, and your bundle identifiers in the table `notification_phones`.

## 6. Instant changes (optional)

The app hears of changes through Supabase Realtime, which every Supabase project has. Without it, friends' check-ins show after up to a minute. The part below is for the way to the boards.

`services/realtime-gateway/` passes changes from the database to an MQTT broker such as Mosquitto. Its [README](../services/realtime-gateway/README.md) covers the settings.

Boards you build yourself do not get broker logins by default. Before you turn that on (`broker_login_for_self_registered_enabled` in `device_identity_settings`), the broker must have TLS, one login per board, and rules that keep each board to its own topics. The tool that copies board logins from the database to the broker is not published, so you would need to write that part. Most home servers are fine without it.

## Keeping it up to date

After you pull a new version, run `npx supabase db push`, then rebuild the firmware and the setup page. Update the database first: new firmware can depend on it.

Boards built this way do not update themselves unless you publish releases in your own database. Install a new version by plugging the board into your setup page, [with its power supply off](#4-setup-page). It keeps the board's days.

## If something does not work

- **The board joins Wi-Fi but never finishes setup:** check the project address and key in the firmware. Watch the board's log with `pio device monitor`. That needs USB, so [take the power supply off first](#4-setup-page).
- **The email has a link instead of a code:** one of the two templates in step 2 is unchanged.
- **The setup page refuses the key:** it accepts only a public key (`sb_publishable_...`, or the older anon key of the same project as the address), never a secret one.
