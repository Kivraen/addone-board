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

`user_engagement` carries the time a page was in view when someone leaves it.

Every event has `area`: `site`, `app` or `setup`.

Rules
- Never send a name, an email, a habit, an ID or typed text. In the app and on the setup page a press sends its words only when they stand in our code (`labelsIn` in `build.mjs`); "Follow <name>" becomes "Follow …" and anything else "(other)". A button that shows only what someone typed (a name, a habit, a network) gets `HOLDS_A_NAME` from `lib/measure`, or `data-measure-private` on the setup page, and always counts as "(other)": a name can be one of our words too. Screens that report someone send no words.
- Campaign words (`utm_…`) in a link go to Google as they are, if they are plain. Never put a name, an ID or an address into one of our own links.
- Google's own script (gtag.js) must never run on our pages. On about 1 in 100 page loads it also sends the real address to `googletagmanager.com/td`, and no setting stops that. `measure.js` sends the hits itself, to `www.google-analytics.com/g/collect`, and the pages' policy allows no other Google address. Google doesn't document this form; it is the one its script uses. If counts stop in Realtime, compare with what that script sends on a test page.
- Nothing goes to Google before a person may be counted: from the start in United States time zones without Global Privacy Control, elsewhere after "Yes". The answer is a cookie for justadd.one and app.justadd.one, kept 180 days; a "No" also stops other open tabs, at their next event or when they come back into view. Global Privacy Control wins over an earlier "Yes". The Privacy page has a button to change it.
- The email settings and feedback pages never load it: their addresses hold a private token.
- In Google Analytics, keep "Enhanced measurement" off: that is a setting of Google's script, which we don't use.
- Test a change in a real browser on a page whose address holds a made-up ID and name, also with `?gtm_latency=1`: every request to Google is a `/g/collect`, and neither appears in any of them. Then look in Realtime.
- When this list changes, change the words in `app/privacy.tsx`, `app/terms.tsx` and, on the website, `web/site/pages/privacy.html` and `terms.html` too.

The website (`web/site`) uses the same folder.
