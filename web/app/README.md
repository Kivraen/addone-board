# Web app

The AddOne app for browsers. It is the same Expo code as the iPhone app; files ending in `.web.ts` or `.web.tsx` hold what differs. It is at [app.justadd.one](https://app.justadd.one), with its own copy of the setup page at `/setup/`.

- Build: `node web/app/build.mjs` (writes `web/app/dist/`, about 30 seconds)
- Work on it: `npx expo start --web` under Node 22.13+ or 24.3+
- Settings: the same cloud settings as the setup page (`web/setup/config.mjs`). `ADDONE_WEB_BASE_PATH` serves it from a path, such as `/app`.

Beside each large text, font and WebAssembly file the build writes a Brotli copy (`.br`). A server that does not know them can ignore them.

The output is static. A server must send `index.html` for every unknown path, because the app reads its screen from the address, and a real 404 for missing files under `_expo/`, `assets/`, `icons/` and `vendor/`.

## Try it on your own computer, without publishing

```sh
ADDONE_WEB_FIRMWARE_DIR=<firmware folder> node web/app/build.mjs
node web/app/serve.mjs            # http://localhost:8090, setup page at /setup/
```

The firmware folder is the one the setup page installs from (`web/setup/README.md`, "Hosting"); without it, the setup page stops after the check with "No firmware is available right now", also for boards that already run AddOne.

Chrome allows USB on `localhost`, so a board can be set up from there. A phone on the same Wi-Fi can open the app at the address the command prints; USB setup works only on the computer itself. It uses the dev project unless the setup config says otherwise.

Only the screens, with a sample board and no account or server: `node web/app/sample.mjs` (http://localhost:8091).

## What differs from the iPhone app

Error reports: the browser version uses `@sentry/browser` directly (`lib/observability/sentry-sdk.web.ts`), without the screen recordings and feedback form that `@sentry/react-native` brings. Keep its version equal to the one `@sentry/react-native` asks for.

| iPhone app | In a browser |
|---|---|
| Joins the board's own Wi-Fi to set it up | The setup page does it over a USB cable. Needs a browser with Web Serial (Chrome or Edge on a computer; newer Chrome on some Android phones). No browser on an iPhone has it. |
| Setup gives a reset board its days back, or moves an old board's habit to its replacement | Home does the first by itself and asks about the second once the new board appears (`setup-follow-up.web.tsx`); also under Board settings, "Move a habit here" |
| 3D board that tilts with the phone | The flat board, with the same lights |
| Drag to reorder boards | Up and down buttons |
| Share sheet for a board picture | The share sheet where the browser has one, otherwise a download |
| Crops a profile photo by hand | The middle square is used |

Everything else is the same screen. A side menu and a two-column Home appear from 960 px (`lib/web-layout.ts`).

## Rules

- No third-party hosts: fonts, the Lottie player's WebAssembly file and icons come from this folder's build. The content security policy (`config.mjs`) allows only the page's own host, the one cloud and, when set, the address for error reports and Google Analytics.
- Google Analytics only when the build gets `ADDONE_GA_ID` (`web/measure/README.md`). Error reports only when the build gets `ADDONE_WEB_SENTRY_DSN`: the message, the screen and the account ID, cleaned by `lib/observability/privacy-core.ts`.
- Screens with unsaved edits call `useWebUnsavedGuard`, because the navigator does not see the browser's Back and Reload buttons.
