# AddOne Device AP Provisioning Contract

Last locked: March 16, 2026. R2, R5 S3, S7 and USB sections added December 2026 (unreleased firmware; the Canonical Spec, "Setup and recovery from R5", states the product behaviour).

This document defines the local first-boot / recovery contract between:
- the AddOne mobile app while connected to the temporary device AP
- the device firmware HTTP server running on that AP

This document covers only the local AP handoff. For cloud claim and steady-state sync, see [AddOne_Device_Cloud_Contract.md](AddOne_Device_Cloud_Contract.md).

## Scope
- v1 provisioning transport is `temporary AP mode`, not LAN discovery.
- Wi-Fi is required for first-user v1 setup.
- The printed customer QR stays generic and points to `justadd.one/start`.
- The app creates a cloud onboarding session first, then hands local Wi-Fi credentials and the one-time claim token to the device over AP.
- The AP handoff should collect only what is needed to get the device online.
- Recovery reuses the same AP/session contract. For an already-owned device, reclaiming through the same owner is idempotent and acts as Wi-Fi reprovisioning, not ownership transfer.
- First-user v1 stores one active Wi-Fi profile only. Recovery overwrites the previous credentials instead of keeping multiple saved networks.
- Firmware from R5 S3: the new network replaces the saved one only after the claim made over it succeeds. Until then the board keeps the old one, and goes back to it if the new one fails (see "Keep the new Wi-Fi only after the claim" below).
- Recovery AP can be entered:
  - by app command while the device is still online
  - or by holding the main button for `5 seconds` while the device is already running
- Boot-time button hold (held from power-on; R2 design 3.12, firmware with board identity):
  - released before 10 seconds: no reset (3 to 5 s arms the bench QA mode, 5 to 10 s opens Wi-Fi recovery, as before). The reset starts when the button is let go, not when 10 s is reached.
  - released between 10 and 15 seconds: factory reset (Wi-Fi, claim, settings and history go; the board identity stays)
  - released between 15 and 45 seconds: the board shows "press to confirm". The button is ignored for 0.5 s; then, within the next 10 s, pressing and holding 3 s confirms a full wipe, which erases all storage including the identity. The 3 s hold must finish inside the window, and a press that began during the 0.5 s pause must be let go first. A tap, a shorter hold, or no press at all ends in an ordinary factory reset when the window closes.
  - still held at 45 seconds: treated as a stuck button; nothing runs and the board boots normally.
  - while an update awaits boot confirmation, the hold ends at 10 seconds and nothing runs.
  - a full wipe is also available over USB with the bench `wipe` command (needs `"confirm":"wipe"`).
- Missing Wi-Fi by itself must never force AP mode on an already provisioned offline-capable device.

## Local Network Assumptions
- Device AP SSID pattern: `AddOne-XXXX`
- Default device AP base URL: `http://192.168.4.1`
- Local API namespace: `/api/v1/provisioning`
- Local API is reachable only while the phone is directly connected to the device AP.

Notes:
- The device AP should not expose this provisioning API on the customer LAN.
- The hotspot is open (no Wi-Fi password). Shipped firmware takes the session body in plaintext. From R5 S7 firmware the body is encrypted after a pairing (section "Hotspot pairing"), and plaintext is accepted only for a Wi-Fi change on a board that is set up; from 2.2.1 it is never accepted.
- Wi-Fi credentials stay local to the phone and the device. They are not stored in Supabase.

## Endpoint: `GET /api/v1/provisioning/info`

Purpose:
- confirm the phone is talking to an AddOne AP
- expose enough metadata for the app to render a trustworthy setup state

Example response:

```json
{
  "schema_version": 1,
  "device_ap_ssid": "AddOne-7F2A",
  "hardware_uid": "AK_0123456789ABCDEF01234567",
  "identity_scheme": "hmac-sha256-v1",
  "hardware_profile": "addone-v1",
  "firmware_version": "0.9.0-dev",
  "provisioning_state": "ready",
  "pairing_scheme": "p256-commit-sas-v1",
  "pair_ready": true
}
```

Rules:
- `provisioning_state` values are `ready | busy | provisioned`.
- `hardware_profile` and `firmware_version` are optional but strongly preferred.
- `hardware_uid` (firmware 2.0.0-beta.24 and later) is the board ID the cloud claim will use: `AO_<MAC>` for boards set up before R2, `AK_<24 hex>` for self-built boards. The app binds its onboarding session to it. Empty only if the board could not create its identity on this boot.
- `identity_scheme` is `hmac-sha256-v1` when the board holds an identity, `none` otherwise. With `none` the claim will be refused; the board shows the failure pattern.
- Older firmware omits both fields.
- `pairing_scheme` (firmware with hotspot pairing, R5 S7): exactly `p256-commit-sas-v1`. The app pairs whenever it sees this exact string; anything else, or no field, means "no pairing" (design 3.4).
- `pair_ready` (same firmware): `true` when a pair request would be answered now (pair budget left and no pairing in progress). When `false` the app says "Don't press the button. Unplug the board, plug it back in, then tap Try again." before trying.

## Endpoint: `GET /api/v1/provisioning/networks`

Purpose:
- scan nearby Wi-Fi networks from the device itself
- let the app present a pick-list instead of forcing manual SSID entry every time

Example response:

```json
{
  "schema_version": 1,
  "networks": [
    {
      "ssid": "Home WiFi",
      "rssi": -54,
      "secure": true
    },
    {
      "ssid": "Guest",
      "rssi": -71,
      "secure": false
    }
  ]
}
```

Rules:
- response includes only visible SSIDs
- duplicate SSIDs should be collapsed
- `rssi` may be `null` if the device cannot provide it
- `secure` indicates whether a password is required
- the app must still offer a hidden/manual SSID fallback

## Endpoint: `POST /api/v1/provisioning/session`

Purpose:
- persist Wi-Fi credentials locally
- persist the one-time cloud claim context
- transition the device out of AP mode and toward cloud claim redemption

Request payload:

```json
{
  "schema_version": 1,
  "claim_token": "opaque-one-time-token",
  "onboarding_session_id": "uuid",
  "wifi_ssid": "Home WiFi",
  "wifi_password": "secret",
  "hardware_profile_hint": "addone-v1"
}
```

Rules:
- `schema_version` is required and must be `1`.
- `claim_token` is required and one-time. It is not a secret on its own: since R2 the cloud accepts it only together with a proof from the board's identity, and only for the `hardware_uid` the session was bound to. It must be 1 to 256 printable ASCII characters with no leading or trailing space; anything else makes the board refuse the claim.
- `onboarding_session_id` is required for logging, support, and correlation.
- `wifi_ssid` is required.
- `wifi_password` may be empty for open networks.
- `hardware_profile_hint` is optional and is only a hint for logging/debugging. `null` counts as not sent.
- Limits (firmware from R5 S3, same codec as USB `setup_provision`): `wifi_ssid` 1 to 32 bytes, `wifi_password` at most 63 bytes, `onboarding_session_id` UUID-shaped, `hardware_profile_hint` at most 31 bytes. A value over a limit is refused with 400; nothing is cut short.
- The device saves the attempt before it answers (candidate network first, claim token last); see the commit rule below.

Success response:

```json
{
  "schema_version": 1,
  "accepted": true,
  "next_step": "connect_to_cloud",
  "reboot_required": true,
  "message": "Provisioning accepted."
}
```

Failure response:

```json
{
  "schema_version": 1,
  "accepted": false,
  "next_step": "retry",
  "reboot_required": false,
  "message": "Provisioning payload was invalid."
}
```

Failure answers (firmware from R5 S3; all carry the failure body above with a `message`; from R5 S7 some also carry an `error` name):
- `400`: malformed payload, unsupported schema version, a missing or invalid field (the message names it).
- `403`: this plaintext (`schema_version` 1) request reached a board with firmware 2.2.1 or newer (any board, so an app from before pairing shows its message), or, up to 2.2.0, a board that is not set up (not ready for tracking, or no operating token), for example after a factory reset. Such a board is set up over USB or over the paired hotspot. Design 3.3. From S7 the body is refused unread (only `schema_version` is looked at; any body that is not `schema_version` 2 counts) and the answer is `{"schema_version":1,"accepted":false,"next_step":"retry","reboot_required":false,"error":"pairing_required","message":"This board needs the latest AddOne app, or set it up from the web page over USB."}`. The v1.0.2 app shows `message`.
- `409`: another setup attempt is pending and this request is from a different sender (different session or claim token). From S7 also `"error":"busy"`.
- `500`: the board could not save the attempt. From S7 also `"error":"storage_failed"`.
- `503`: the board is checking an update, resetting or in bench QA. From S7 also `"error":"not_available"`.
- From S7, a v2 body whose decrypted JSON is not a valid v1 body: `400` with `"error":"session_invalid"` and the codec's `message`.
- From S7 (review 6), refused before the body is read: `413` `request_too_large` (over the cap below), `408` `request_timeout` (head or body not complete in time), `400` `bad_request`, `415` `unsupported_media_type`; same failure body, with the `error` name.

Session error names, all on the failure body above: `pairing_required` (403), `busy` (409), `not_available` (503), `session_invalid` (400), `storage_failed` (500), plus the request refusals above. A v2 session's own pairing errors (`pair_*`) are `{"error":"<name>"}` (next section).

The same sender (same session and claim token) may send again: the same content is answered `accepted` without restarting anything; a new network name or password replaces its own attempt.

## Hotspot pairing `p256-commit-sas-v1` (firmware from R5 S7, unreleased)

The design is `Docs/plans/r5-browser-setup-design.md` 3.2-3.4; the shared vectors are `firmware/test/vectors/pairing_p256_commit_sas_v1.json`. Firmware: `src/pairing_core.*` (rules), `src/pairing_http.*` (this wire format and the request limits), `src/pairing_wiring.*` (grants, exits, button, LEDs), `src/ap_server.*` (socket I/O and timers only). This firmware is not released to shipped boards.

All binary fields are base64url without padding. Every pairing error answer is `{"error":"<name>"}`.

Request limits (reviews 6 and 7). The setup hotspot has its own small HTTP server (not Arduino's WebServer): one connection at a time; the next ones wait in the listen backlog (4) and their own clock starts when they are picked up. Each loop pass reads what has arrived, never blocking:
- One 2 s deadline, from when the board picks up the connection, covers the whole request, head and body; otherwise `408`. The request head (request line, headers, blank line) is at most 1,024 bytes (`431`) and may come in as many TCP segments as it likes. A slow client never holds the loop, and holds the one connection slot for about 2.5 s at most (2 s plus the close drain).
- Every answer has `Content-Length` and `Connection: close` (one request per connection). After it the board shuts its sending side and reads what the client still sends (up to 4 KB, 500 ms) before closing, so refusals arrive as readable 4xx answers, not a reset. `Expect: 100-continue` (only that value) is answered `100 Continue` before the body; the old app's routes, bodies, status codes and `Content-Type: application/json` are unchanged.
- `GET …/pair/status` query: `pair_id` and `nonce`, raw base64url (no `%` escapes or `+`), at most 128 bytes and 4 `&`-separated parts; a repeated key, an empty part or a part without `=` gets `pair_bad_request`. Unknown keys are ignored.
- `GET …/networks` keeps its scan for 10 s and answers from that; it never starts a scan while a pairing is under way (waiting for the reveal, the interrupted pattern, a code on the LEDs, confirmed: anything but idle or ready), answering the last scan, or `503 {"error":"not_available"}` when there is none, so polling it cannot freeze the LEDs. It lists the strongest 20 distinct non-empty SSIDs, strongest first, at most 3 KB in all; every control byte in an SSID is written as `\u00XX`. Every answer (at most about 3.2 KB with its head) goes out in one non-blocking send that fits the socket's send buffer, so a client that never reads cannot stall the loop.
- Bytes after the declared body are ignored and dropped (one request per connection), however they were split across segments.
- Only these routes exist on the hotspot (on the home network: section "On the home network"): `GET /`, `GET …/info`, `GET …/networks`, `GET …/pair/status`, `POST …/pair`, `POST …/pair/reveal`, `POST …/session`, and the three `/api/v1/local/` routes of the board's own page (section "The board's own page"). Another path: `404`; another method: `405`.
- POST bodies: at most 256 bytes (pair), 512 (reveal), 1,600 (session). `Content-Length` (digits, once) over the cap: `413` before a byte is read. The body must arrive inside the same 2 s (`408`). No `Transfer-Encoding`, no `multipart/` body (`415`), no query string on a POST (`400`, so `?plain=` never mixes with the body). A GET carries no body.
- The head and the body are read straight from the socket (`recv`, not the Arduino client's heap receive buffer) into two fixed buffers and wiped on every exit (answer, refusal, timeout, disconnect, hotspot stop). A refused plaintext v1 body is read and wiped, never parsed as a Wi-Fi request. lwIP's own packet buffers, which held the bytes on their way in, cannot be wiped by the firmware.
- Refusals use `{"error":"<name>"}` (`request_too_large`, `request_timeout`, `bad_request`, `unsupported_media_type`, `not_found`, `method_not_allowed`); on the session path the v1 failure body with that `error`.

| Step | Request | 200 answer |
|---|---|---|
| Pair | `POST /api/v1/provisioning/pair` `{"commit"}` (32 bytes) | `{"pair_id","board_pub","nb"}` (22 characters, 65-byte point, 16 bytes) |
| Reveal | `POST /api/v1/provisioning/pair/reveal` `{"pair_id","app_pub","na"}` (65-byte point, 16 bytes) | `{"pair_id","status":"pending"}`; an exact repeat is answered 200 again |
| Status | `GET /api/v1/provisioning/pair/status?pair_id=…&nonce=…` (nonce: 16 random bytes per poll) | `{"pair_id","status"}` plus `"mac"` (32 bytes) for `pending` and `confirmed` once the reveal was accepted |
| Session | `POST /api/v1/provisioning/session` `{"schema_version":2,"pair_id","nonce","ct"}` (12-byte nonce, `ct` = AES-256-GCM ciphertext of the v1 JSON with the 16-byte tag appended; AAD = `"addone-ap-session-v2"` followed by the 22 characters of `pair_id`) | the v1 success body above |

- `status` is one of `pending`, `confirmed`, `used`, `replaced`, `refused`, `expired`, `unknown`. `mac` = HMAC-SHA256(`k_status`, `"addone-pair-status-v1"` ‖ `pair_id` ‖ `status` ‖ nonce bytes).
- Errors: 400 `pair_bad_request`, `pair_open_failed`; 403 `pair_refused`; 404 `pair_unknown`; 409 `pair_replaced`, `pair_busy`, `pair_already_revealed`, `pair_not_confirmed`, `pair_used`, `pair_needs_button`; 410 `pair_expired`; 429 `pair_rate_limited`; 500 `pair_internal`.
- Malformed requests (not one JSON object, a repeated member, a member of the wrong type, base64url that is not strict, a value too long for its buffer, a body over 256 bytes for pair, 512 for reveal, 1,600 for a v2 session) get `pair_bad_request` and change nothing. Base64url values of the wrong decoded length go to the core: a wrong commit length is `pair_bad_request`; a wrong `app_pub` or `na` length at the reveal ends the pairing (`pair_refused`); a wrong nonce length at the session is `pair_bad_request` and nothing is decrypted.
- Status: a missing `pair_id` or `nonce`, a `pair_id` that is not 22 base64url characters (it is never echoed), or a nonce that is not 16 bytes gets `pair_bad_request`. A well-formed `pair_id` the board does not know answers `unknown`.
- Session v2, in order: the body's shape; then, if the board is checking an update, resetting or in QA, 503 `not_available` without decrypting (the confirmed pairing keeps its send window); then the core (`pair_unknown`, `pair_not_confirmed`, `pair_bad_request`, `pair_open_failed`; the third failed tag ends the pairing as `pair_refused`); then the decrypted v1 JSON goes through the same codec and the same provisioning path as a plaintext body (source "paired hotspot", which replaces any pending attempt). The answer is the v1 session body. If the decrypted JSON is not a valid v1 body the answer is 400 with `"error":"session_invalid"` and the codec's `message`. A payload that fails validation after it was opened (`session_invalid`, or a provisioning refusal: `busy`, `storage_failed`) still spends the pairing: the core marks it used when it opens, so the phone needs a new grant (replug, hold or recovery command) for another try.
- A v2 session is accepted on any board, set up or not.
- The board logs only fixed texts (`pairing: pair answered`, `pairing refused`, …) and error names; never a body, key, nonce, the code, a `pair_id` or the payload.

Grants (the pair budget is 3 answers, set by each grant, never added). The decisions are `src/pairing_wiring.*` (host-tested):
- a boot straight into setup after a power-on or the reset button (on the ESP32 both report `ESP_RST_POWERON`; `ESP_RST_EXT` is not used by this chip), once per boot. Never after a software restart (OTA, `esp_restart`), a panic, a watchdog, deep sleep, brownout or SDIO reset, except the one-shot below;
- a power-on boot of an owned board whose "owner recovery open" flag is set (NVS `ao_pair/owner_rec`, one byte): set when setup is entered by the hold or the owner's command, cleared when the board leaves setup by any path (claimed, cancelled by a press, idle return to tracking, a USB attempt back on the saved network, a factory reset), and when any provisioning attempt is accepted (the owner's recovery has handed over to it). With the flag, a power-on boot goes straight back into setup (as the boot-time recovery hold does) and grants as above, so "Unplug the board, plug it back in, then tap Try again." works for owned boards too. Not while an update waits for its boot check, and not while an attempt (claim) is pending: a power blip during the resumed candidate join keeps the radio on that join;
- the first boot after a factory reset started by the boot hold or the owner's cloud `factory_reset` command (not bench QA, nothing over the hotspot): `performFactoryReset_` writes the next reset epoch to `ao_pair/fr_grant` (a factory reset does not erase `ao_pair`) after the erase marker is gone, just before the restart. At boot, after the saved network is loaded and an interrupted reset is finished, and before the hotspot can open, the key is deleted and committed first; the boot grants only if that commit succeeded, the value equals the current reset epoch, the reset reason is a software reset, the board boots into setup and is not set up. A power-on boot deletes it too (it grants by itself). The delete is tried on every boot that finds the key, whatever the reset reason, and a flag whose delete did not commit never grants; It shares the core's once-per-boot latch with the power-on grant;
- the 5-second hold that takes the board from tracking (or reward, or the time error screen) into setup;
- the owner's `enter_wifi_recovery` cloud command.
- Nothing else: not a hold while the setup hotspot is open (ignored; and every entry into setup without a grant still opens setup in the core, so the core refuses it too), not a short press, not the hotspot reopening after a failed or reverted attempt, not a reconnect escalation, not a USB attempt, not the setup tick. The budget goes to 0 when the hotspot stops (`ApServer::stop()` ends the pairing at once), when the board leaves setup, and whenever any provisioning attempt is accepted (USB, paired, and up to 2.2.0 plaintext v1 on a set-up board).

Button in setup: the firmware records the debounced down and up edge times of every release. A release held at most 1.5 s is passed to the core as a press only if the button went down at least 2 s after the code was first DRAWN on the LEDs (a stalled loop that drew it late moves the guard; nothing drawn, no press); the core then checks its own 2 s from when the code became visible. 1.5 s to 5 s is nothing; a 5 s hold in setup is dropped. Presses made in setup never reach tracking (no habit toggle), including a press still held when the board leaves setup (its release counts for nothing, and it never becomes a hold), and a press whose raw edge came before leaving setup but was still inside the debounce window. Outside setup nothing changed.

Cancel (from firmware 2.2.1): on a board in an account and set up, one short press while no pairing is running closes setup. The board goes back to tracking and joins its saved network, without a restart. The press must have gone down at least 2 s after the last pairing ended, and it does nothing while a new network is being tried. On a board that is not set up it does nothing; a board without an account closes its hotspot with the 5 s hold, as before.

LEDs in setup (the core times them; redrawn every loop):
- Idle: the existing setup look (centre dot);
- Ready (a grant is waiting): the centre dot plus the four corner LEDs;
- Waiting (answered a pair request, no digits yet): three dots, one bright at a time;
- Interrupted (a pairing was replaced, refused or expired; at least 3 s): an orange X;
- Code: five white digits, zero-padded, 3×5 font, columns 1-19 and rows 1-5 counting from 0 (the grid is columns 0-20, rows 0-7), one free column between digits;
- Confirmed: a green check mark.

### Bench checks before S7 is accepted (in this order)

1. QA `pairing_self_test`: every check `true`, 14 of 14 invalid points refused; record `keygen_us`, `ecdh_us`, `gcm_open_us`, `stack_free_min_after_bytes` (loop task, 8,192 bytes) and `free_heap_bytes`. Then run one real pairing and read the loop task's high-water mark again (it must stay above 1 KB).
2. Reset reasons in the boot log (`Pairing: reset reason N`, then `Pairing: boot into setup: …`): plug in, the EN button, a reset from esptool or the web page over USB, a factory reset's own reboot, an OTA reboot. Only the first three may say "granted", plus the factory reset's reboot when it was started by the boot hold or the app (item 12).
3. LEDs: the code is readable at the lowest and the highest ambient brightness; Ready, Waiting, Interrupted (at least 3 s), Code and Confirmed are told apart by someone who has not seen them before.
4. Button: a press 2 s after the code appears confirms; a press in the first 2 s, a 2 s hold and a 5 s hold in setup do nothing (no grant, hotspot stays); after the claim, today's habit was not toggled by the confirm press.
5. Grants: 5 s hold from tracking gives `pair_ready: true`; the app's recovery command gives `pair_ready: true`; a hotspot reopened after a failed attempt (wrong password) gives `pair_ready: false`; three pair requests spend it.
6. The new app end to end on a new board and on an owned board (Wi-Fi change); the v1.0.2 app on a reset board shows the 403 message; the v1.0.2 app still changes Wi-Fi on an owned board.
7. While the phone polls status every second: the LEDs and the button stay responsive, and no watchdog fires during key generation or ECDH.
8. A serial capture of a whole pairing holds no body, key, nonce, code, `pair_id` or payload.
9. Requests (S1): from a laptop on the hotspot, a POST with `Content-Length: 100000` gets 413 at once and free heap does not drop; a 1,601-byte session body gets 413; a flood of 1,600-byte bodies (several clients) leaves free heap steady; a slow drip (one header byte per second, and separately one body byte per second) is cut at 2 s with 408 while the LEDs and button stay responsive; a truncated `multipart/form-data` POST gets 415 and the board does not hang; `POST …/session?plain={}` gets 400; `curl` with `Expect: 100-continue` (bodies over 1 KB) gets `100 Continue` at once and works; a head sent in two writes 50 ms apart (`printf` the first half, sleep, the rest, over `nc`) is answered normally; every refusal above arrives as a readable 4xx body with no connection reset (`curl -v` shows the body, no "Connection reset by peer"); `GET …/pair/status?` followed by 300 `&` gets `pair_bad_request`; the 2 s count from pickup: with one client holding a connection open (sending nothing), a second client's request is answered within about 2.5 s, after the first is cut with 408; polling `/networks` every second does not freeze the LEDs (a new scan at most every 10 s, none while a pairing is under way). Also: with 60 or more broadcast SSIDs nearby, a client that requests `/networks` and never reads: time the LED freeze (only the scan itself, no stall on the send); an SSID containing byte 0x01 gives valid JSON (`jq` parses it); 16 clients that request `/networks` and never ACK: free heap steady, no reset; the new app pairing while a script holds the connection slot: the app never shows a press instruction and ends at "use USB"; status poll round trip p50 / p99 from a real iPhone and a real Android phone over 2 minutes, with 0 timeouts; the old app v1.0.2 on iOS and on Android: info, networks and session on a set-up board work as before, and a not-set-up board answers 403 `pairing_required`; a request whose client half-closes after sending (`shutdown(SHUT_WR)`) is answered; a client reset in the middle of a body, then the next request is served at once; the hotspot stopping while a slow client is connected (no hang, the next hotspot serves normally).
10. Drawn-code guard (S2): stall the loop (e.g. hold the networks scan open, or a debug delay build) across the moment the code becomes visible, press 2.5 s after the reveal but before the digits appear: not confirmed; press 2 s after the digits appear: confirmed.
11. Owner recovery replug (A): on an owned board, open Wi-Fi recovery with the 5 s hold, unplug, plug back in: the board comes up in setup with `pair_ready: true`; the same after the app's recovery command; after a successful Wi-Fi change, after a cancel or the idle return to tracking, a replug boots into tracking. A software reset (esptool `--after soft_reset`, or a crash) with the flag set does not grant.
12. Factory-reset grant (B): factory reset with the boot hold, and separately with the app's command: the board's own reboot comes up with `pair_ready: true` and the log says "boot after a factory reset"; a bench QA reset does not; a second software restart right after does not grant again; cut power after the reset log line "the next boot may grant" but before the restart: the next (power-on) boot grants once and the flag is gone.

## Keep the new Wi-Fi only after the claim (firmware from R5 S3)

- The saved network lives in the firmware's own storage (`ao_wifi/net`, one blob: name and password together). The ESP-IDF Wi-Fi store is no longer written by joins (`WiFi.persistent(false)`); it receives a copy of each committed network, so older firmware after a rollback still connects.
- A network saved with a password is joined only if it asks for WPA or better (from 2.2.1). An open network with the same name is left alone. So a WEP router, or a password saved for a network that has none, no longer works.
- On the first boot after an update from older firmware, the saved network is copied from the ESP-IDF store. If that store holds something the firmware cannot read, the board keeps reconnecting from it as before, and a failed attempt goes back to it (not to the hotspot).
- If `ao_wifi/net` is there but cannot be read (read error, wrong size, unknown version), it is left as it is: nothing is copied over it, the store is not written, and the board reconnects from the radio's own config.
- `ao_wifi/sysFp` holds a 32-bit hash of what the ESP-IDF store is known to hold (no second copy of the password), and `ao_wifi/sysEpoch` the factory-reset counter at that time. Rule: the store alone never makes the board lose a working saved network. At each boot:
  - the store holds a whole network that differs from the hash: older firmware changed it after a rollback; it is copied again.
  - the store is empty (an empty config, not just absent), the hash is known, and the reset counter has grown since: older firmware's factory reset; the saved network is forgotten.
  - anything else (store absent, unreadable, emptied without a reset, a copy that failed): the saved network is kept and copied into the store again.
- `ao_wifi/sysNext` is written before every copy into the store; if it cannot be written the store is not touched. A boot that finds it still applies older firmware's factory reset (empty store, counter grown) first, and takes a whole network that is neither the one being copied, nor the one before it, nor shares its name or password with the saved network, as an owner's move. Otherwise it keeps the saved network and copies again, so a store holding half of two networks is never taken for an owner's change. (An owner who changed only the password under older firmware while a copy was cut short is overwritten; accepted.)
- An accepted request is saved as an attempt: the candidate network, a minute counter, then the session id and the claim token (last). The board joins the candidate by name.
- The claim is made only while the board is on the candidate. `claimed`: the candidate becomes the saved network (one write), it is copied to the ESP-IDF store, then the attempt is cleared (claim token first). The copy is best effort: if it fails the attempt still finishes. The board retries it only while it is connected to the saved network (never during an attempt, and the retry never stops the station), 1, 5 and 30 minutes after the failures, then at the next boot. If the driver cannot be switched back to RAM storage after a copy, it is retried, then the radio is restarted when the hotspot is down; if that is not possible the board takes no new setup attempt (`storage_failed`) until it restarts.
- A factory reset writes `ao_wifi/erasing` (with the reset counter it leads to), erases the attempt (claim token first), the ESP-IDF store (the station is stopped first; one retry), then `ao_wifi`, then the claim keys, ready flag and cloud credentials, and removes `ao_wifi/erasing` last. A boot that finds the mark finishes the reset, unless the mark is stale: the counter has reached the reset's target and a network is saved again (only a new setup saves one), in which case the mark is removed and nothing is wiped. Removals are retried once and logged. If the store still cannot be emptied, `ao_wifi/eraseStore` stays until it can: meanwhile the old network is neither copied back nor joined.
- The attempt ends without saving and the board goes back to the saved network when: the router refuses the password 3 times in a row over at least 30 s, the claim answer is final (for example `owned_by_other_account`), the user cancels (USB), or 20 minutes pass with the attempt pending. The 20 minutes count across reboots. A join that hears nothing is started again after 20 s (60 s when the board is on the network and waits for an address), a refused one after 3 s (2.0.0: every 60 s); the board reports `wifi_failed` once a minute meanwhile.
- If nothing is saved, or the saved network does not connect within 60 s after going back, the board opens the hotspot. On a board that is set up, a hotspot that nobody uses for 5 minutes (no phone on it, no attempt) closes again and the board goes back to tracking. A hotspot the owner opened (button or app) waits longer, also after a failed attempt: from firmware 2.2.1 it closes after 10 minutes with no phone on it, and after 30 minutes with one, but never during an attempt, which starts both waits again. A replug starts them again too. Up to firmware 2.2.0 it never closes by itself.
- Tracking reconnects to the saved network with three quick tries (15 s each, 5 s and 15 s apart), then one try every 2 minutes for ever; it never opens the hotspot by itself. Shipped firmware (since 0eeb929) stops after the third try until a state change or a power cycle.
- A reboot or power cut during an attempt resumes it (same network, same claim); the deadline keeps counting.

### Bench checks before S3 is accepted (in this order)

1. Store layout and upgrade: dump `sta.ssid` / `sta.pswd` from a board that older firmware set up; confirm the assumed layout (36-byte `sta.ssid`, 64/65-byte `sta.pswd`) and that `esp_wifi_set_config` writes `sta.ssid` before `sta.pswd`; then upgrade (the copy) and boot again (`Saved Wi-Fi: already saved`). Include a router with a 64-hex PSK (store unreadable: a failed USB attempt goes back to it, not to the hotspot).
2. Router outage of 10 minutes with no button press, on old firmware and on new firmware: record whether each rejoins by itself (old firmware is expected not to).
3. Mirror while connected, then roll back to older firmware: it connects; change Wi-Fi with the old app; update again: the board joins the newer network.
4. Factory reset with a power cut at several points: the old network never comes back; the reset finishes at the next boot; a board set up again afterwards is not wiped.
5. v1.0.2 app recovery on an owned board, once with the phone staying on the hotspot and once with the phone leaving it: the hotspot stays while the owner's session lasts (10 minutes without a phone, 30 with one); a failed attempt does not close it.
6. Older firmware's factory reset after an upgrade and a rollback: the next update forgets the network (counter grew); without the reset it keeps it.
7. Also: `esp_wifi_set_config` while the station is connecting (mirror, clear, putting the radio's config back); nvs nearly full; wrong password three times over USB and over the hotspot.

`GET /info` during an attempt started over the hotspot: `busy` while joining; `ready` with `last_failure_reason` after each failed join (the board keeps retrying in the background until the attempt ends); `provisioned` once on the new network (the hotspot then stops). An attempt that ends leaves the hotspot open (or reopens it after a final claim answer), as before.

## USB setup `addone-setup-serial-v1` (firmware from R5 S2/S3, unreleased)

The same setup over the USB cable, for the setup web page. Fields and rules in full: design `Docs/plans/r5-browser-setup-design.md` 2.3. Code: `firmware/src/serial_setup.*`, page side `lib/setup/serial-protocol.ts`.

- One JSON object per line at 115200 baud, at most 1,024 characters, on the same serial port as the bench QA commands (`Serial.setRxBufferSize(2048)`). The board answers with `setup_response` lines (carrying the command's `id` and `"rx":{"len","crc32"}` of the line it received; the host resends the same `id` on a mismatch) and `setup_event` lines.
- Commands: `setup_info` (board ID, identity, firmware version, state; starts the radio if needed and creates the identity), `setup_provision` (the v1 `POST /session` body; same codec and same provisioning path as the hotspot, so the commit rule below applies), `setup_cancel` (drops a pending attempt), `setup_scan` (the `GET /networks` list; refused with `busy`, `provisioning_busy`, `wifi_joining`, `pairing_active` or `scan_busy`; `scan_failed` after 12 s; the last list again within 10 s; firmware before S5 answers `not_available`). `GET /networks` answers from its cache or 503 `not_available` while a USB scan runs.
- Events: `wifi_connecting`, `wifi_connected`, `wifi_failed`, `claim_retry`, `claimed`, `claim_failed`, `reverted`, `hotspot_reopened`, with optional `reason` and `message`.
- `setup_*` commands do not need QA access and never switch QA mode on. No authentication beyond the cable. A USB attempt replaces any pending hotspot attempt and ends any pairing.
- The Wi-Fi password and the claim token are never printed.

## Setup without an account (`setup_local`, firmware 2.0.0)

A board can work with no account and no server. The setup page sends one more USB command, `setup_local`; the board's own page on the hotspot sends the same payload (below). Code: `firmware/src/local_setup.*`, `FirmwareApp::applyLocalSetup_`, page side `lib/setup/local.ts`.

Payload, all fields required unless noted; unknown fields are ignored:

| Field | Value |
|---|---|
| `schema_version` | `1` |
| `utc` | the computer's time, whole seconds since 1970 (a number) |
| `habit_name` | 1 to 63 bytes of UTF-8 |
| `timezone` | an IANA name or a fixed offset such as `UTC+05:30` |
| `day_reset` | `HH:MM` |
| `recipe` | `simple` or `weekly_goal` |
| `weekly_target` | 1 to 7, only with `weekly_goal` |
| `confirm_date` | optional, `true` or `false`: the date is right although days would be lost (see `date_check`) |

- Answer: `today` (the board's local day after the setup) and `keeps_time` (false when no clock chip was found: the time is lost with the power). Errors: `not_available`, `invalid_payload`, `has_account`, `busy`, `timezone_unknown`, `time_invalid`, `date_check`, `storage_failed`.
- A wrong date can cost days: the board drops days after a date that goes back, and days scroll away when it goes far ahead. So a board in this mode answers `date_check` and changes nothing when the new date is before a day it recorded, or more than 30 days after its newest day. The page asks; saving again sends `confirm_date: true`. A date before 2026-12-01 is always `time_invalid`. A far forward date that was confirmed can still be undone within 10 minutes.
- With a clock chip and no internet time in the last 2 hours, the running clock follows the chip (compared every 5 minutes). The chip is set only by a time server or by this command.
- `setup_info` also reports `time_set`, `rtc_present`, `standalone` and `local` (the saved settings, or null), so the page can fill the form for a later change.
- The first setup clears the board and starts today. Sending it again changes the settings and the clock and keeps the days and the start day; a start day the corrected clock has not reached yet moves to today. While no day is marked, every save starts the habit today: a board is often set up first and built weeks later, and those weeks are not missed ones.
- The board never moves back by itself. When its clock is 4 or more days before the newest day it has seen (a dying clock battery), it shows the time mark, takes no presses and changes nothing until someone sends `setup_local` again; `setup_info` then says `time_set: false`. A smaller step back, such as a change of time zone, stops nothing.
- While a board is in this mode it makes no server call of any kind, does not join Wi-Fi and does not look for updates. Updates come over USB or through the board's own page.
- The 5 s button hold opens the setup hotspot as on any board. A second hold, 5 minutes with nobody connected, or 30 minutes in all (unless a file is being sent), goes back to the habit.
- An account can take the board over later through the normal claim. The mode then ends, the days stay, and the start day goes to the server with the first snapshot (`settings.local_start_date`, cloud contract). A factory reset clears all of it.
- The mode has its own storage, `ao_local` (`on`, `start`). It is not `readyTrack`: that flag says an account owns the board.
- Known gap: a power cut in the moment between the server's yes to a claim and the board saving it leaves the board in this mode. Claiming again fixes it.

## The board's own page (firmware 2.0.0)

A closed case has no USB opening, so a finished board can be changed without a cable. Hold the button 5 s, join the board's Wi-Fi, open `http://192.168.4.1`. The page (`firmware/src/board_page_html.h`) is in the firmware and needs no internet. It asks for a Wi-Fi password only in builds with the home network part, and sends it encrypted (next section). Code: `src/board_page.*`, `src/local_update.*`, `ApServer`.

**It opens by itself** on a board without an account, and on any board whose build has no server address. While the hotspot is open the board answers every name lookup (UDP 53, `src/hotspot_dns.h`) with its own address, and sends any path it does not have to `http://192.168.4.1/` (302 instead of 404). A phone's own check for internet lands there: an iPhone opens the page in a small window, Android offers "Sign in to network". That small window may not be able to choose a firmware file; the page then says to type the address in Safari or Chrome. A phone with a fixed private DNS server may not offer it; the address always works. A new board or one in an account, in a build with a server address, does neither, because the phone app joins this hotspot itself and a page popping up would be in its way.

A board never set up is offered `Main habit` with a goal of 3 days a week. After a save the hotspot closes, so the page says so and how to open it again.

| Route | Body | Answer |
|---|---|---|
| `GET /api/v1/local/info` | none | `firmware_version`, `has_account`, `standalone`; when `standalone` also `habit_name`, `timezone`, `day_reset`, `weekly_target` (null in simple mode) |
| `POST /api/v1/local/setup` | the `setup_local` payload, `application/json`, at most 1,024 bytes | `keeps_time`, `today`; the hotspot closes after the answer |
| `POST /api/v1/local/update` | the raw `firmware.bin`, `application/octet-stream` | `code` (5 digits), `version` |

Errors are `{"error","message"}`: 400 for a bad payload or file, 409 for a board that cannot do it now (`has_account`, `not_set_up`, `busy`, and the `setup_local` errors). All three routes need `Host: 192.168.4.1` (else 403 `wrong_host`) and the POSTs need exactly that content type (else 415), so a web page from elsewhere cannot use a visitor's browser to change the board.

**Settings** work on a new board and on a board without an account. A board in an account answers `has_account` and changes nothing.

**Firmware file**, only on a board already set up without an account:
1. The file goes into the unused update slot as it arrives; the running version is not touched. No byte for 10 s, or a closed connection, drops it.
2. The board checks the ESP32 image header, the mark `ADDONE-FIRMWARE|<hardware profile>|<version>|` (same profile, version not older than the running one), the size, and the image's own SHA-256.
3. The board shows a random 5-digit code on its lights and the page shows the code from the answer. One short press, begun at least 1 s after the code came up, installs the file and restarts. After 3 minutes, or when the hotspot closes, the file is dropped.
4. The new version must run for 30 s, showing the habit or asking for the time with its main loop alive, before it is kept (`OtaClient::confirmWithoutAccount`). A crash or a power cut before that brings the old version back. The button hold does nothing in those 30 s.

**What protects it, and what does not.** The hotspot is open Wi-Fi and is up only on a new board or after someone held the button, and closes after a save, a second hold, or 5 minutes with nobody connected. While it is up, anyone in Wi-Fi range can open the page and change the habit or the clock. Nobody can install firmware without the button press. Firmware files are not signed: the checks catch the wrong file, not a hostile one, and someone actively faking the board's Wi-Fi could show their own page. Take firmware only from the project's release page, and do not press when the codes differ.

## On the home network (firmware 2.0.0, public builds only: `ADDONE_HOME_NETWORK`)

A board without an account can join the home Wi-Fi and serve its own web app there: the board's picture, days, habit, lights. It makes no call to any AddOne server; from the internet it asks only time servers. Code: `src/home_page.*` (requests), `src/home_access.*` (who may), `src/home_page_html.h` (the page), `src/firmware_home.cpp` (the board's side).

**Joining over USB.** The setup page does this right after `setup_local`, and the step can be skipped. `setup_scan` lists the networks; `setup_provision` takes the plain v1 body with `claim_token` `addone-home-network` and a random `onboarding_session_id`; `claimed` means the board is on the network. The password goes through the cable unencrypted and is kept in the board's flash, readable by someone who has the board.

`setup_home` (no fields) answers `{"network","name","address","key"}`: the saved Wi-Fi (empty: none), `addone-xxxx.local`, the IP address and a new browser key (both empty while the board is not on the network). A key made here needs no code from the lights, because whoever holds the cable holds the board. The page shows `http://<address>/#k=<key>` as a QR code; the part after `#` never leaves the browser. The key works until it is forgotten: "Disconnect the other browsers", forgetting the Wi-Fi, a factory reset, or eight newer browsers. Firmware without the home network answers `not_available`, and the page ends setup without the step.

**Joining from a phone.** Hold the button 5 s, join the board's Wi-Fi, its page opens; choose the network under "Home Wi-Fi". The page pairs like the app (`p256-commit-sas-v1`: a code on the lights, one button press) and sends the normal encrypted v1 body with `claim_token` `addone-home-network` and a random `onboarding_session_id`. Its script, `GET /wifi.js`, is built from `web/board/wifi.ts` with the pairing code the app and the setup page use. The board takes this token only while it runs without an account; there is nothing to claim, so being on the network completes the attempt, and the commit rule keeps an older network until then. A join that fails ends the attempt at once (no 20 minutes of retries); `last_failure_reason` says why, and another try needs a new hold. When it works the hotspot closes and the board goes back to the habit. Another network can be chosen the same way at any time; the old one is kept until the new one works.

`GET /api/v1/local/info` then also has `home`: `name` (`addone-xxxx.local`, the hotspot's name in lower case), `network` (empty when none is saved) and `address` (the last one, empty when not joined since the start). `POST /api/v1/local/forget-wifi` (`{}`) forgets the network and every connected browser.

**On the network** the board answers at `http://addone-xxxx.local` and at its IP address, port 80, while the hotspot is closed. The hotspot's routes do not exist there, and the other way round; in particular a firmware file is taken only on the hotspot.

| Route | Body | Answer |
|---|---|---|
| `GET /` | none | the page |
| `GET /api/v1/home/info` | none | `connected`: whether this browser's key is good |
| `POST /api/v1/home/connect` | `{}` | `code_shown`; the lights show a 5-digit code. 429 `wait` or `locked` |
| `POST /api/v1/home/code` | `{"code":"01234"}` | `key` (32 hex characters). 403 `wrong_code` or `no_code` |
| `GET /api/v1/home/board` | none, with key | the board: `name`, `address`, habit, look, `today`, `start`, `days` (the contract window ending today), `lights` (168 digits, top row first: 0 off, 1 day, 2 week done, 3 week missed); `today` is null while the board has no time |
| `POST /api/v1/home/day` | `{"date","done"}`, with key | the board |
| `POST /api/v1/home/look` | `{"brightness" 0-100,"ambient_auto","palette"}`, with key | the board |
| `POST /api/v1/home/setup` | the `setup_local` payload, with key | the board, or the `setup_local` errors. With time from a server in the last 2 hours the board ignores `utc` |
| `POST /api/v1/home/forget-others` | `{}`, with key | `ok`; only this browser stays connected |

The key goes in `X-AddOne-Key`; without a good one: 401 `not_connected`. `Host` must be the board's name or address (else 403), so a page elsewhere cannot reach it by pointing its own name at the board. POSTs need `application/json`.

**Who gets in.** Someone who can see the board: they type the code from its lights. A code lasts 2 minutes and 3 tries; a short press puts it away. After a missed code the next one waits 30 s, doubling to 30 minutes, and after 10 missed in a row none is shown until the button is held for 5 s: at most 30 guesses in 100,000. Eight browsers stay connected; a ninth replaces the oldest. A factory reset forgets them all.

**What this does not protect.** It is plain http, because browsers accept no certificate for a device like this. Someone already on the home network who records its traffic can copy a browser's key and then change days, habit and lights, not firmware and not the Wi-Fi. Anyone on the network can make the lights show a code. While the hotspot is open, anyone in range can forget the home Wi-Fi, as they can change the habit.

One connection is served at a time. Browsers open spare connections and say nothing on them; one that has been silent for 300 ms gives way when another waits.

## App Responsibilities
1. User signs in first.
2. App creates a cloud onboarding session and gets the raw `claim_token`.
3. User joins the AddOne AP.
4. App verifies `GET /info`.
5. App requests `GET /networks` and shows the SSID list with manual hidden-network fallback.
6. App sends `POST /session`. The R5 app pairs first whenever `/info` offers `p256-commit-sas-v1` and sends the v2 (encrypted) body; it never sends plaintext for a new setup (design 3.4).
7. Only after the local AP request is accepted should the app mark the cloud onboarding session as `awaiting_cloud`.
8. App then waits for the device to redeem the claim in cloud.

## Firmware Responsibilities
1. Start AP automatically on first boot with no saved Wi-Fi.
2. Start AP only on first boot, explicit recovery request, or a runtime Wi-Fi recovery hold.
3. Serve the local provisioning endpoints only while AP mode is active.
4. Validate and persist the AP payload as a setup attempt.
5. Join the new Wi-Fi; stop the hotspot once connected.
6. Redeem the claim in cloud using `redeem_device_onboarding_claim(...)`; keep the new Wi-Fi only when it answers `claimed`.
7. Start normal `heartbeat + realtime subscribe + fallback command poll + runtime snapshot push` behavior after claim.

## Current Implementation Status
- The app now builds and validates the exact `POST /session` payload locally.
- The app now attempts the real `GET /info` and `POST /session` calls against the configured AddOne AP base URL.
- The app now requests a real device-side Wi-Fi scan list from `GET /api/v1/provisioning/networks`.
- The app stores Wi-Fi details only in local UI state during staging.
- The app UI now reflects the real AP handoff flow.
- Firmware v2 now includes the real AP endpoint layer for:
  - `GET /api/v1/provisioning/info`
  - `GET /api/v1/provisioning/networks`
  - `POST /api/v1/provisioning/session`
  - from R5 S7 (unreleased): `POST /pair`, `POST /pair/reveal`, `GET /pair/status` and the encrypted `schema_version` 2 session
- Firmware v2 now persists pending claim context locally and starts STA connection from the submitted Wi-Fi payload. From R5 S3 the hotspot and USB `setup_provision` share one path (`firmware/src/provisioning_service.*`) with the commit rule above.
- Firmware v2 now hands off from AP provisioning into cloud claim redemption and first heartbeat plumbing.
- Firmware v2 now also includes steady-state command pull / ack, runtime snapshot upload, and MQTT realtime support on top of this provisioning flow.
- The remaining work is real-device/router validation and onboarding/recovery UX polish, not missing transport plumbing.
