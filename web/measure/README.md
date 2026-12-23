# Visits and button presses

One script (`measure.js`) counts visits and presses with Google Analytics on justadd.one, in the web app and on the setup page. A build includes it only with `ADDONE_GA_ID=G-…` in its environment, so a copy of this repository counts nothing. The iPhone app does not use it.

| Event | When | Details |
|---|---|---|
| `page_view` | a page or screen opens | `screen`: the page, or the route's pattern such as `/devices/[deviceId]/history` |
| `press` | any button, link, tab, switch or drop-down | `label`, `kind`; on the website also `section` and `link_url` |
| `section_view` | a section of the home page is reached, once each | `section` |
| `file_download` | a print file or template | `file_name`, `section` |
| `kit_signup` | the kit form was accepted | |
| `setup_step`, `setup_done`, `setup_failed` | the setup page moves on | `step`, `reason` |
| `sign_in_completed`, `day_toggle`, `device_connected`, … | the steps in `lib/observability/event-taxonomy.ts` | only the details listed in `lib/measure.web.ts` |

Every event has `area`: `site`, `app` or `setup`.

Rules
- Never send a name, an email, a habit, an ID or typed text. In the app and on the setup page a press sends its words only when they stand in our code (`labelsIn` in `build.mjs`); "Follow <name>" becomes "Follow …" and anything else "(other)". Screens that report someone send no words.
- Nothing loads from Google before a person may be counted: from the start in United States time zones without Global Privacy Control, elsewhere after "Yes". The answer is a cookie for justadd.one and app.justadd.one, kept 180 days; a "No" also stops other open tabs. Global Privacy Control wins over an earlier "Yes". The Privacy page has a button to change it.
- The email settings and feedback pages never load it: their addresses hold a private token.
- In Google Analytics, keep "Enhanced measurement" off: it would send full addresses and links by itself.
- Google's container for the ID (Admin, Data streams, the stream, Configure tag settings, Tags) ignores the settings in our `config`. The same ones are set there: `send_page_view` false, `allow_google_signals` false, `allow_ad_personalization_signals` false, `cookie_expires` 34128000. Without them Google sends a second page view, so the script also puts the clean address, title and origin on every event, and by `set` before Google's script starts.
- Test a change with Google's real script, with every hit stopped and read (`en`, `dl`, `dr`, `dt` in the address and in each line of the body), not only with a stand-in.
- When this list changes, change the words in `app/privacy.tsx`, `app/terms.tsx` and, on the website, `web/site/pages/privacy.html` and `terms.html` too.

The website (`web/site`) uses the same folder.
