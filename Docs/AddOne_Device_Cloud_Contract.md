# AddOne Device Cloud Contract

> **For boards you build yourself:** no account, no server and no light sensor are needed. Where this older document says otherwise, the build guide (`hardware/README.md`) and the main README win.

Last locked: March 26, 2026
Board identity (R2 Phase A) added: December 13, 2026. See `Docs/plans/r2-board-identity-design.md` for the reasoning. Where that design and this document differ, this document follows the code.

This document defines the v1 contract between:
- the mobile app during onboarding
- the device firmware during setup and steady-state sync
- the Supabase backend

This is the current target contract. Most of it now exists in this repo and staging/beta infrastructure. The remaining work is end-to-end hardware validation, beta bring-up, and custom reward asset sync.

For the local AP HTTP contract, see [AddOne_Device_AP_Provisioning_Contract.md](AddOne_Device_AP_Provisioning_Contract.md).
For the low-latency device delivery lane, see AddOne_Device_Realtime_Transport.md.

## Identity Model

Status (2026-12-24): R2 Phase A and Phase B (R4) are live since 2026-12-23, also on hardware. Self-built (`AK_`) boards get a broker login like every other board.

### Two kinds of board ID
- `AO_<MAC>`: the ID of every board made before R2 and of every board that has been claimed under old firmware. It is `AO_` plus the chip MAC. The ID is not a secret.
- `AK_<24 hex>`: the ID of a self-built board. It is a fingerprint of the board's proof key (27 characters). Nobody can register an `AK_` ID without the key that hashes to it.
- Nothing may depend on the shape of the ID beyond `^[A-Z0-9_]{6,40}$`.
- A board with no stored identity and no sign of an earlier claim (blank storage) picks the `AK_` form at boot. A board that was claimed before keeps its `AO_` ID. A board with storage that proves nothing either way starts as `AO_` (provisional) and locks to `AO_` on its first successful claim. If the server answers `not_registered` or `legacy_claim_closed` for a provisional `AO_` board, it switches once to an `AK_` ID and the user runs setup again.
- The user never types the ID in the normal customer flow.

### Secrets
- Root secret: 32 random bytes, created once on the board in its own storage namespace (`ao_ident`). It never leaves the board.
- Proof key `K`: derived from the root. The server stores `K` in the private table `device_identities` (no client role can read it) and checks an HMAC with it on every claim.
- Operating token (`device_auth_token`): the bearer token for everyday calls. The backend stores only a hash, in the private table `device_auth_tokens`. The old column `devices.device_auth_token_hash` is kept for compatibility and is always null. The server records when the hash was installed (`token_installed_at`).
- The broker login (`device_mqtt_credentials`) stays separate from both.

### Definitions (scheme `hmac-sha256-v1`)
```
env        = "prod" | "dev"      -- build-time label, one per backend project
root       = 32 random bytes
K          = HMAC-SHA256(key = root, msg = "addone/cloud-proof/v1/" + env)
uid (AK_)  = "AK_" + UPPERHEX(first 12 bytes of SHA-256("addone-uid-v1" LF || K))
token_hash = lowerhex(SHA-256(device_auth_token))
claim_msg  = "addone-claim-v1" LF hardware_uid LF claim_token LF token_hash LF reset_epoch
proof      = lowerhex(HMAC-SHA256(key = K, msg = claim_msg))
```
Encoding rules (firmware and SQL, tested with shared vectors):
- ASCII only. `LF` is the single byte 0x0A. No trailing LF.
- `hardware_uid`, `claim_token` and `device_auth_token` are used exactly as sent. The server rejects (it does not trim) an empty value, a value with leading or trailing whitespace, or a control character. `hardware_uid` matches `^[A-Z0-9_]{6,40}$`.
- `reset_epoch` is decimal, no sign, no leading zeros, 0 to 4294967295.
- `identity_key` and `identity_proof` are exactly 64 lower-case hex characters.
- `identity_alg` is `hmac-sha256-v1`. Any other value is refused as malformed input.
- `token_hash` equals `public.hash_claim_token(device_auth_token)`.
- The same board has a different `K` and `AK_` ID in the dev and prod projects, because `env` differs.

### What survives a reset
| Item | Factory reset | Full wipe |
|---|---|---|
| Root secret, ID mode, `reg`, `conflict` flags (`ao_ident`) | kept | erased |
| Operating token | cleared | erased |
| Broker login | cleared | erased |
| Reset counter (`resetEpoch`) | kept, incremented | erased |
| Pending claim, Wi-Fi and user state | cleared | erased |
| Saved network (`ao_wifi`), setup attempt (`ao_claim`: `cand`, `candMinutes`) and the ESP-IDF Wi-Fi store | cleared | erased |

- `reg` means the server holds this board's key for this environment. `conflict` means the server holds a different key.
- A factory reset never changes the board's identity or ID.
- A full wipe erases the whole storage partition. The board comes back as a new `AK_` board with a new root. It is started by a USB serial command or a boot hold: hold the button from power-on past 15 s (up to 45 s), release, then press and hold for 3 s inside a 10 s window. Anything else is an ordinary factory reset. Before erasing, the board tries the same cloud reset report as a factory reset.
- The Arduino core can erase storage on its own when it has no free page. The board then comes back as a new board. The heartbeat reports storage usage so this can be seen coming.
- A storage fault never creates a new identity. A board with a damaged identity area keeps working locally, refuses to claim or enrol, and needs a full wipe.

### Ownership rule
- A board that has an approved owner never changes owner. A claim from another account is refused (`owned_by_other_account`) whatever proof it carries.
- Ownership ends only when the owner removes the board, the account is deleted, an operator releases the board, or the board is fully wiped (which makes it a new board).
- Removing a board, deleting an account and a factory reset never touch `device_identities`.
- `devices.reclaim_user_id` names the one account that may claim an ownerless board back without a bound session. `finalize_device_account_removal` sets it from the approved owner membership it finds before it revokes memberships. A replacement restore sets it to the caller on the board it leaves. `operator_release_device` sets it to the account the operator names, or null. Account deletion leaves it null. Any successful claim clears it. The column is blanked for viewers.
- A one-time backfill filled it for boards already in the `removed` state: the most recently revoked owner, unless that user has an open account deletion request.
- A claim that gives a board with an identity a new owner needs a session bound to that board (`bind_device_onboarding_session`), unless the claimant is `reclaim_user_id`. The setup session of app v1.0.2 is not bound, so v1.0.2 cannot set up an `AK_` board or hand an enrolled `AO_` board to a new owner.

## Factory Stage
- Flash firmware.
- Generate or assign:
  - `hardware_uid`
  - `device_auth_token`
- Register the device in backend via `register_factory_device(...)`. This applies to `AO_` boards only. `register_factory_device` and `preregister_factory_device_identity` raise `Self-built (AK_) boards register themselves during setup.` for an `AK_` ID.
- Run QA:
  - LED matrix
  - RTC
  - ambient sensor
  - button
  - firmware version
- Reset the device to the unprovisioned customer state before shipping.

Self-built boards skip this stage. They need no pre-registration. A board registers itself during its first claim (`redeem_device_claim_with_identity`), inside one transaction, when all of these hold:
- the ID has the `AK_` form and equals the fingerprint of the supplied `identity_key`;
- the proof is valid;
- the setup session is bound to that ID;
- `self_registration_enabled` is on, the firmware is not below the floor, and the limits below allow it.
The server then creates the `devices` row and the `device_identities` row (`origin = 'self_registered'`), claims the board for the session's account and stores the hash of the board's token.

## Customer Onboarding Flow
1. User scans the generic QR on the device back and lands on `justadd.one/start`.
2. User signs in to the AddOne app.
3. App creates an onboarding session with `create_device_onboarding_session(...)`. For a board with an identity, the app reads `hardware_uid` and `identity_scheme` from the AP `/info` answer and binds the session with `bind_device_onboarding_session(...)`, then calls `mark_device_onboarding_waiting(...)`.
4. App receives a one-time `claim_token`.
5. User joins the temporary `AddOne-XXXX` AP.
6. App sends Wi-Fi credentials and the claim token to the device over AP.
7. Device joins home Wi-Fi and reaches cloud.
8. Device redeems the onboarding claim. Current firmware calls `redeem_device_claim_with_identity(...)`. Old firmware calls `redeem_device_onboarding_claim(...)`.
9. Backend binds the device to the signed-in user.
10. App sees the session move to `claimed` and finishes setup.
11. Online devices should then use the realtime transport lane for low-latency command delivery, with polling retained only as fallback.

USB setup from the setup web page (R5, unreleased): the page signs in, reads `hardware_uid` with the USB `setup_info` command, calls `create_device_onboarding_session(...)` and then `bind_device_onboarding_session(...)` **before** it sends anything to the board, sends the Wi-Fi details and claim token with `setup_provision`, then calls `mark_device_onboarding_waiting(...)` and follows the session until it is `claimed`. Steps 7 to 10 are the same. The USB commands are in the AP contract, "USB setup".

## AP Provisioning Handoff
- The exact local payload and endpoint contract now live in [AddOne_Device_AP_Provisioning_Contract.md](AddOne_Device_AP_Provisioning_Contract.md).
- Wi-Fi credentials stay local to the device and are not stored in Supabase.
- `claim_token` is one-time and short-lived.
- Deeper settings like habit name, target, or rewards are not required during AP provisioning.

## Cloud RPCs

### `create_device_onboarding_session(...)`
Called by:
- authenticated app user

Purpose:
- creates a short-lived claim session
- returns the raw one-time `claim_token` once

### `mark_device_onboarding_waiting(...)`
Called by:
- authenticated app user

Purpose:
- marks the session as waiting for the device to reach cloud after AP provisioning

### `redeem_device_claim_with_identity(...)`
Called by:
- device firmware after it gets online (current firmware)

Grants: `anon`, `authenticated`.

Arguments (JSON names have the `p_` prefix):
- `claim_token` (required)
- `hardware_uid` (required)
- `device_auth_token` (required)
- `reset_epoch` (default 0)
- `identity_alg` (default null; null or `hmac-sha256-v1`)
- `identity_key` (default null; 64 lower-case hex; sent while the board has not recorded `reg` for this environment, and always while `conflict` is set)
- `identity_proof` (required; 64 lower-case hex)
- `hardware_profile`, `firmware_version`, `name` (optional)

Answer: `{status, reason, message}`. The function raises (HTTP 400) only for malformed input: a bad `claim_token`, `hardware_uid` or `device_auth_token`, a `reset_epoch` out of range, an unsupported `identity_alg`, a bad `identity_key` or `identity_proof`, or a profile, firmware or name that is too long. The error text never repeats the value.

Order of checks:
1. Find the session by claim token, in any status. None: `expired / session_invalid`.
2. Replay: the session is already `claimed` for this board, the stored token hash equals the hash of the token sent and the proof is valid. Answer `claimed`, change nothing, even after the session's expiry time.
3. A session that is not `awaiting_ap` or `awaiting_cloud`: `expired / session_invalid`. A session past `expires_at`: it is marked `expired`, answer `expired / session_expired`.
4. A recovery session works only on the board it names: otherwise `rejected / session_bound_to_other_board`. A session bound to another ID: the same answer.
5. The proof and the ownership rule, then the firmware floor, binding, registration switch and limits.

A session is marked `failed` (with the message) by a refusal only when both hold: the caller proved it is the board, and the session is bound to this ID or its account owns the board or is its `reclaim_user_id`. Every other refusal leaves the session as it was and writes no event, so someone who has only a sniffed claim token cannot use a session up. A recovery session fails only for the board it names. Event rows (`registered`, `claim`, `enrolled`, `key_replaced`, `key_forgotten`, `conflict` (first time), `revoked`, `released`, `global_alert`, `global_cap`) are written only when state changes.

| `status` | `reason` | Session | Board does |
|---|---|---|---|
| `claimed` | none | `claimed` | Success. Keep the attempt's network as the saved one (from R5 S3), then clear the pending claim. A fingerprint board sets `reg`. A provisional `AO_` board locks to `AO_`. An `AO_` board does not set `reg` here; it relies on `enroll_device_identity`. |
| `retry` | `session_not_bound` | unchanged | Ask again in 3 s while the session lasts. |
| `retry` | `identity_key_required` | unchanged | Clear `reg` and ask again at once with `identity_key`. If it comes back a second time, treat it as `identity_proof_invalid`. |
| `rejected` | `identity_proof_invalid` | unchanged | Final for this attempt. Clear the pending claim, go back to the saved network (from R5 S3), show failure, reopen the hotspot (a board that is set up and was changed over USB returns to tracking instead). In the dev project (`debug_proof_echo` on) the answer also carries `claim_msg_sha256`. |
| `rejected` | `identity_key_mismatch` | unchanged | Final. Set `conflict`. As above. |
| `rejected` | `session_bound_to_other_board` | unchanged | Final. As above. |
| `failed` | `owned_by_other_account` | `failed` if consumable | Final. As above. |
| `failed` | `not_registered` | unchanged | Final. A provisional `AO_` board switches once to an `AK_` ID first. |
| `failed` | `legacy_claim_closed` | `failed` if consumable | Final. A provisional `AO_` board switches once to an `AK_` ID. Message: "This board needs current firmware. Wipe it to start fresh." |
| `failed` | `registration_closed`, `registration_limit`, `account_registration_limit`, `claim_limit` | `failed` if consumable | Final for this attempt. Do not retry automatically. |
| `failed` | `identity_revoked`, `firmware_too_old` | `failed` if consumable | Final. |
| `expired` | `session_expired`, `session_invalid` | expired or unchanged | Final. |
| HTTP 404 (function unknown) | | | `AO_` board: fall back to `redeem_device_onboarding_claim`. `AK_` board: retry every 30 s. |
| HTTP 400 | | | Retry 5 times, then final. |
| Network error, timeout, HTTP 5xx or 429, or an answer the board does not know | | | Retry with backoff, 3 s doubling to 60 s. Never clears the pending claim. |

Rules behind the answers:
- Board has an identity: the proof is checked against the stored key. A different `identity_key` than the stored one is `identity_key_mismatch`, except in the repair case below.
- Repair of a wrong key on an old board: the stored identity is `legacy_mac` and not revoked, the session's account is the approved owner, the stored token hash equals the hash of the token sent, and the proof is valid under the supplied key. The stored key is replaced (`origin = 'legacy_replaced'`, event `key_replaced`).
- `AO_` board with no identity: the board must send `identity_key` (`retry / identity_key_required` if it did not). The proof must be valid under that key. The key is enrolled in the claim only when the claimant is already the approved owner, the board presented the token already stored for it, and that token is at least `enrolment_min_token_age_hours` old (default 24). A claim that installs a new token enrols nothing.
- `AK_` ID with no device row: needs `identity_key` whose fingerprint is the ID, and a valid proof. Then the session must be bound (`retry / session_not_bound`), `self_registration_enabled` must be on (`registration_closed`), and the limits below apply.
- Owned by another account: `owned_by_other_account`. Ownerless board with an identity: the session must be bound unless the claimant is `reclaim_user_id`. Ownerless `AO_` board with no identity: `legacy_claim_closed` unless the claimant is `reclaim_user_id` or `legacy_ownerless_claim_enabled` is on (default off).
- A revoked identity answers `identity_revoked`.
- A firmware version below `identity_min_firmware_version` (or one that cannot be read) answers `firmware_too_old`.
- On success the server stores the hash of the token sent (so the proof replaces whatever hash was stored), revokes any broker password issued under the old token, marks the session `claimed`, and clears `reclaim_user_id`.

### `redeem_device_onboarding_claim(...)`
Called by:
- device firmware after it gets online (firmware from before R2, and current firmware as a fallback for `AO_` boards when the new RPC is missing)

Payload (unchanged):
- `claim_token`
- `hardware_uid`
- `hardware_profile`
- `firmware_version`
- optional `name`
- optional `device_auth_token`
- optional `reset_epoch` (default 0)

Returns the session row, as before. Both redeem RPCs run one internal function, so the rules are the same.

Purpose:
- validates the one-time claim
- attaches the device to the owner
- stores the hash of the device auth secret in `device_auth_tokens` if the board has none registered yet

What changed for old firmware (the old RPC carries no proof, so it serves only `AO_` boards that have no identity):
- A board owned by another account is refused. The old transfer after a reported factory reset is gone.
- An ownerless board is closed (`legacy_claim_closed`), except to its `reclaim_user_id`. The holder flashes current firmware after an erase; the board then registers itself as an `AK_` board.
- An unknown `AO_` ID, any `AK_` ID, and any board that has an identity are refused. The session is left untouched.
- R1's token rule still applies. If a hash is already stored and the caller presents a different token or none, the claim is refused and nothing changes. The exception is the board's own account presenting a new token (a board reset while offline): the stored hash is replaced and the old broker password revoked.
- The session is marked `failed` only for an old-board rule outcome (`owned_by_other_account`, `legacy_claim_closed`) on an `AO_` board with no identity, and only when the session is bound to the board or its account owns it or may reclaim it. In every other case the session row comes back unchanged. App v1.0.2 does not bind, so it shows no message when a user sets up a board that still belongs to another account; the session waits until it expires.
- Replay: the same claim token, ID and a matching stored token hash returns the claimed session row, but only for a board with no identity. For a board with an identity, only the new RPC answers a replay.
- A claim token that matches no session raises `Onboarding session is invalid or already used.`
- Old firmware treats any answer other than `claimed` as a retry every 3 s until the user runs setup again.

### `bind_device_onboarding_session(...)`
Called by:
- authenticated app user

Arguments: `session_id`, `hardware_uid`.

Purpose:
- records the ID the app read from the board (`/api/v1/provisioning/info`) on the user's own session, in `bound_hardware_uid` and `bound_at`
- the session must be `awaiting_ap` or `awaiting_cloud` and not expired
- binding the same ID again returns the session; binding a different ID raises `Onboarding session is already bound to another board.`
- returns the session row

Over the hotspot the bind lands a few seconds after the AP handoff. The board waits (`retry / session_not_bound`) until it does.

### `enroll_device_identity(...)`
Called by:
- device firmware (an `AO_` board that updated over the air)

Grants: `anon`, `authenticated`.

Arguments: `hardware_uid`, `device_auth_token`, `identity_alg` (`hmac-sha256-v1`), `identity_key` (64 lower-case hex). Authentication uses the operating token, as for every device RPC; an authentication failure raises.

The board calls it after its update is confirmed and a heartbeat succeeded, at most once an hour.

| `status` | `reason` | Board does |
|---|---|---|
| `enrolled` | none | Final. Set `reg`. The same key again also answers `enrolled`, with no event. |
| `rejected` | `identity_key_mismatch` | Final. Set `conflict`, log once, keep working. One `conflict` event the first time. |
| `rejected` | `no_owner` | Stop until the next successful claim. |
| `rejected` | `identity_revoked` | Stop until the next successful claim. |
| `retry` | `token_too_new` | Try again later; nothing is logged. |

- The board must have an approved owner.
- For a board with no identity, the stored operating token must be at least `enrolment_min_token_age_hours` old (default 24 hours), or the answer is `retry / token_too_new`. Reason: someone who raced a sniffed claim token could otherwise fix their own key on an owned old board. Their token is replaced when the owner sets the board up again, long before it is a day old.
- The stored identity is `legacy_mac` (or `fingerprint` if the key hashes to the ID), `origin = 'legacy_enrolled'`, event `enrolled`.

### `forget_device_identity_from_app(...)`
Called by:
- authenticated app user (the board's approved owner)

Argument: `device_id`. Anyone else gets `Only the board's owner can do this.`

Purpose: the way out when a stranger pinned a key to an old board.
- Answers `forgotten` and clears the stored key, the board's stored token hash and its broker login. It does not touch memberships. One `key_forgotten` event. The owner sets the board up again, which installs its real token, and the board can enrol its own key.
- `forgotten / no_identity` when the board has no identity.
- `rejected / identity_revoked`: a revoked identity stays revoked.
- `rejected / fingerprint_identity`: an `AK_` identity is the board's ID. The way out is a full wipe.

### `issue_device_mqtt_credentials(...)`
Called by:
- device firmware after authenticated cloud access is available

Payload:
- `hardware_uid`
- `device_auth_token`

Purpose:
- authenticates the device over the product-auth path
- returns the device-scoped MQTT username and password for the broker transport lane
- keeps MQTT transport auth separate from `device_auth_token`
- raises `broker_login_unavailable` for a self-built (`AK_`, `uid_kind = 'fingerprint'`) board while `broker_login_for_self_registered_enabled` is false (the default), and for any board whose identity is revoked. The board keeps working over HTTPS: it pushes its state and fetches commands by polling every 5 s. New firmware asks again no sooner than once an hour. Turning the setting off later only stops new logins; existing ones are not touched. Boards with no identity and enrolled `AO_` boards are not affected.

### `device_heartbeat(...)`
Called by:
- device firmware

Payload:
- `hardware_uid`
- `device_auth_token`
- `firmware_version`
- `hardware_profile`
- optional `last_sync_at`
- optional `nvs_used_entries` (integer)
- optional `nvs_free_entries` (integer)

Purpose:
- authenticates the device
- stores the two storage-usage numbers in `device_health` (service-role read) so an automatic storage erase can be seen coming; values outside 0 to 65535 are ignored, never refused
- updates `last_seen_at`
- updates `last_sync_at`
- updates firmware/profile metadata if needed

Callers that leave out the two new arguments keep working (the gateway included).

### `device_presence_batch(...)`
Called by:
- the realtime gateway only (service role)

Payload:
- `reports`: an array of up to 500 `device_heartbeat` payloads, one per board

Purpose:
- the same as `device_heartbeat` for each board, tokens included, in one call; boards report presence over MQTT every 60 s and the gateway sends them together every 5 s
- returns the board IDs that were refused

### `pull_device_commands(...)`
Called by:
- device firmware

Payload:
- `hardware_uid`
- `device_auth_token`
- optional `limit`

Purpose:
- authenticates the device
- returns queued commands
- marks newly queued commands as `delivered`
- answers with a `Retry-After` header: the seconds a board with no live connection waits before its next idle poll (`device_identity_settings.idle_poll_seconds`, default 50, allowed 5 to 900)

Notes:
- Firmware 2.0.0: no polling while the live connection works. Without it, poll every 5 s for 2 minutes after activity, then every `Retry-After` seconds plus jitter. On 429, 5xx or a failed request, back off up to 5 minutes.
- A board is shown offline 75 s after it was last seen, so more than about 60 s makes polling boards look offline.
- this remains the fallback / backlog recovery path
- low-latency online delivery now belongs to the MQTT realtime transport layer
- a board that has no time yet (right after a start) keeps a command that needs the day, and those behind it, for up to 60 seconds instead of failing it. `factory_reset` and `enter_wifi_recovery` never wait themselves.
- the board runs polled commands by `requested_at`. A `set_day_state` whose `base_revision` is older is accepted when only settings changed since that revision.

### `ack_device_command(...)`
Called by:
- device firmware

Payload:
- `hardware_uid`
- `device_auth_token`
- `command_id`
- `status` in `applied | failed | cancelled`
- optional `last_error`

Purpose:
- acknowledges execution results for cloud-originated commands

### `upload_device_runtime_snapshot(...)`
Called by:
- device firmware

Payload:
- `hardware_uid`
- `device_auth_token`
- `revision`
- `current_week_start`
- `today_row`
- full `board_days`
- device-confirmed `settings`
- optional `generated_at`

Purpose:
- heals cloud/app state back to the exact current device board
- rewrites the mirrored `device_day_states` read model from the device snapshot
- mirrors device-confirmed runtime settings
- advances device sync timestamps and runtime revision metadata

Days before an account (firmware 2.0.0):
- A board that worked without an account sends `settings.local_start_date` (`YYYY-MM-DD`, the day it began) in every snapshot until one is accepted, then forgets it. A factory reset also clears it.
- On the first snapshot of a board created by a claim, the cloud moves the habit's start back to that day (never later, at most 167 days before the board's today) and takes over the board's mode and goal, unless the owner already chose them in the app.
- Any other time the field is ignored. A value that is not a date is ignored and never refuses the snapshot.

### Firmware OTA control plane

The backend OTA control plane now lives in
[supabase/migrations/20260326153000_add_firmware_ota_control_plane.sql](../supabase/migrations/20260326153000_add_firmware_ota_control_plane.sql)
and stays locked to the safety model in
[firmware/OTA_SAFETY_CONTRACT.md](../firmware/OTA_SAFETY_CONTRACT.md).

Release-state and progress storage now use:
- `firmware_releases`
- `firmware_release_rollout_allowlist`
- `device_firmware_update_requests`
- `device_firmware_ota_events`
- `device_firmware_ota_statuses`

#### `check_device_firmware_release(...)`
Called by:
- device firmware

Payload:
- `hardware_uid`
- `device_auth_token`
- current `firmware_version`
- current confirmed `release_id` when available
- current `partition_layout`

Purpose:
- authenticates the device over the existing product-auth path
- returns one decision row with:
  - `decision`: `none | available | install_ready | blocked`
  - `reason`: a concrete control-plane reason such as `up_to_date`, `user_confirmation_required`, `release_paused`, or `partition_layout_mismatch`
  - `release`: `null` or one release envelope as in
    `firmware/OTA_SAFETY_CONTRACT.md`, "Release Contract"
  - `target_release_id`
  - `install_authorized`
  - optional `request_id`, `command_id`, and `requested_at` when a persisted install request exists
- keeps rollout eligibility authoritative on the HTTPS control plane rather than on MQTT
- enforces the locked `T-038` contract:
  - only one active forward release per `channel + hardware_profile + minimum_partition_layout`
  - partition layout: a release for `addone-dual-ota-v1` (at most 1,310,720 bytes) suits every board; one for `addone-dual-ota-v2` (at most 2,031,616 bytes) suits only boards with that layout, which come from a USB flash of 2.0.0 or later. While a v2 release is the active one, v1 boards on that channel get no updates
  - forward-only installs by default
  - explicit previous-stable rollback only when the current confirmed release is marked `rolled_back`
  - no second OTA target while a different OTA is already in progress

#### `get_device_firmware_update_summary(...)`
Called by:
- authenticated device owner app

Payload:
- `device_id`
- optional current app `version`

Purpose:
- returns one owner-readable OTA summary row without exposing the device auth secret
- gives the app the current firmware version, current OTA state, any eligible user-facing release target, and whether the owner can intentionally request the update right now
- keeps rollout percentage or allowlist checks, version ordering, and active-release selection in the backend instead of recreating them in the app
- judges the layout the board reported at its last update check (`devices.partition_layout`), and `addone-dual-ota-v1` for a board that has not reported one

Return:
- current device firmware version plus firmware channel
- latest OTA state from `device_firmware_ota_statuses`
- optional available release summary:
  - `release_id`
  - `firmware_version`
  - `install_policy`
  - optional minimum app or confirmed firmware versions
- `availability_reason`
- `update_available`
- `can_request_update`

#### `report_device_ota_progress(...)`
Called by:
- device firmware

Payload:
- `hardware_uid`
- `device_auth_token`
- `release_id`
- `state`
- optional `failure_code`
- optional `failure_detail`
- current `firmware_version`

Purpose:
- records device OTA state transitions in `device_firmware_ota_events`
- projects the latest per-device state into `device_firmware_ota_statuses`
- distinguishes download, verify, staging, boot, and rollback failures
- gives the app and operator tooling one durable state model instead of ad hoc serial logs

Return:
- the updated `device_firmware_ota_statuses` row for that device, including:
  - `current_state`
  - `target_release_id`
  - `confirmed_release_id` once a release reports `succeeded`
  - `last_failure_code`
  - `last_failure_detail`
  - `ota_started_at`
  - `ota_completed_at`

#### `begin_firmware_update(...)`
Called by:
- authenticated device owner
- service-role operator tooling

Payload:
- `device_id`
- `release_id`
- optional `request_id`
- optional `request_source` in `user | operator | auto_rollout`

Purpose:
- creates one persisted install request in `device_firmware_update_requests`
- queues one `device_commands.kind = begin_firmware_update` command as the realtime or polling nudge
- records `requested` state in `device_firmware_ota_statuses` before the firmware client starts reporting progress
- keeps the command path separate from the authoritative HTTPS eligibility check

Return:
- `request_id`
- `command_id`
- `release_id`
- `request_status`
- `command_status`
- `requested_at`

#### `get_automatic_updates(device_id)` and `set_automatic_updates(device_id, enabled)`
Called by:
- authenticated device owner

Purpose:
- whether `auto_apply` releases install on this board by themselves; on until the owner turns it off, and on again for a new owner
- turning it off also takes back an automatic install the board has not begun; a running one finishes
- `check_device_firmware_release(...)` then answers `install_ready / auto_apply` and records an `auto_rollout` request, at most three per release and board, a day apart

#### `set_case_color(device_id, color)`
Called by:
- authenticated device owner

Purpose:
- the color the case was printed in, `#RRGGBB`, or null for speckled white; only the app shows it, and nothing goes to the board
- it stays with the hardware when a habit moves; whoever sees the board's colors gets it as `caseColor` in the card's `palette_custom`

#### Service-role rollout management
Called by:
- beta-only operator tooling with the service-role key

Purpose:
- keeps release activation, rollout targeting, and rollback transitions out of ad hoc table edits
- preserves the accepted immutable-release and previous-stable rollback rules in SQL
- leaves per-device install nudges on the existing `begin_firmware_update(...)` path

Operator-only functions:
- `operator_activate_firmware_release(release_id)`
  - activates one draft or paused release
  - archives the current active release for the same `channel + hardware_profile`
  - requires `previous_stable_release_id` on the target release to match the current active release
- `operator_set_firmware_release_rollout(release_id, rollout_mode, rollout_value, hardware_uids[])`
  - updates one release to `allowlist`, `all`, or `percentage`
  - replaces the stored allowlist when `rollout_mode = allowlist`
  - rejects archived or rolled-back releases
- `operator_rollback_firmware_release(release_id)`
  - marks the bad release `rolled_back`
  - re-activates that release's `previous_stable_release_id`, even if the previous stable row was archived
  - rejects rollback when the release does not declare a valid previous stable target

## Limits
All limits live in the one-row table `device_identity_settings` (service role only). Counts use successes only, from `device_identity_events`.

Registration and claims (`redeem_device_claim_with_identity`):
- New boards per account: 5 in 30 days (`max_registrations_per_account_30d`). Answer `failed / account_registration_limit`.
- Boards owned at once per account: 10 (`max_owned_devices_per_account`). Answer `failed / account_registration_limit`.
- Successful claims per account: 20 in 24 hours (`max_claims_per_account_24h`). Answer `failed / claim_limit`.
- Rolling global cap: 3,000 new boards in 24 hours (`global_registration_cap_24h`). Answer `failed / registration_limit`. The count and the insert run under one advisory lock. Accounts older than 30 days (`global_cap_exempt_account_age_days`) are exempt; their per-account limits still apply. The cap clears by itself as the window moves. The first refusal in a window writes one `global_cap` event.
- Alert event `global_alert` at 300 new boards in 24 hours (`global_registration_alert_24h`), at most one per 24 hours.
- `self_registration_enabled` (default on) is an emergency switch. Off: `failed / registration_closed`.
- `legacy_ownerless_claim_enabled` (default off) lets old firmware claim an ownerless `AO_` board; for a supervised bench session only.
- `broker_login_for_self_registered_enabled` (default off). See `issue_device_mqtt_credentials`.
- `enrolment_min_token_age_hours` (default 24).

Commands (database trigger on `device_commands`, for inserts made by a client: `anon` or `authenticated`; service-role and cron inserts are exempt):
- 32 unfinished (`queued` or `delivered`) commands requested in the last 24 hours per board. Over it: `This board already has too many commands waiting. Try again once it has caught up.`
- 120 commands an hour per board, not counting cancelled ones. Over it: `Too many commands were sent to this board in the last hour. Try again later.`
- `factory_reset` and `enter_wifi_recovery` skip the 32 rule but allow one unfinished command of each kind per board (`This request is already on its way to this board.`). They count towards the 120.
- A client cannot back-date a command: `requested_at` is set to now on its inserts.

Firmware floor:
- `identity_min_firmware_version` (null until the rollout step that sets it). For a board that has an identity, `check_device_firmware_release` answers `blocked / identity_floor` for any target below it (previous-stable branch included), `begin_firmware_update` refuses such a target, and `operator_rollback_firmware_release` refuses to reactivate a release below it while any board with an identity is on that channel and hardware profile. A version that cannot be read counts as below the floor.
- The redeem RPC answers `failed / firmware_too_old` below the floor.
- The firmware carries its own floor constant per build profile (prod `2.0.0`; every other profile `2.0.0-beta.24`) and refuses to install a lower version once it has an identity.

Operator functions (service role): `operator_revoke_device_identity(device_id, reason)` stops new claims and broker logins for an identity but leaves ownership and the token as they are. `operator_release_device(device_id, reason, reclaim_user_id)` runs the normal removal and sets `reclaim_user_id`. The reason is required, at most 500 characters.

## Command Semantics
- Device commands are at-least-once, not exactly-once.
- `request_key` is used on the cloud side to avoid duplicate queueing.
- `set_day_state` and `apply_history_draft` carry `base_revision` so the device can reject stale requests.
- `enter_wifi_recovery` is a deliberate owner-triggered command that tells the device to stop normal cloud control and start its temporary `AddOne-XXXX` AP without clearing ownership, history, or settings.
- `begin_firmware_update` now exists as a normal cloud command, but the command is only an install trigger; the device must still re-check release eligibility over authenticated HTTPS before downloading or rebooting into a staged image
- from `20261224120000` on, a channel and hardware profile can have one active release per partition layout. A board is offered the one for its own layout; a v2 board without one is offered the v1 release. The first v2 release names the active v1 release as `previous_stable_release_id`
- operator rollout state changes should go through the service-role rollout functions above instead of direct `firmware_releases` or `firmware_release_rollout_allowlist` edits
- Firmware should tolerate receiving the same command more than once.

### `apply_board_art`: art after a check-in

After a check-in a board can play an animation, then show art, a clock or the number of lit days until the next day or for a while, then its days again. After the animation the days stay for 2.5 seconds with today lit, then change light by light into the art. The board keeps the choice and one piece of art, and plays both without the server. Only a board whose snapshot has `settings.art_caps` of 1 or more takes the command. The app sends it with `send_board_art_from_app(p_device_id, p_choice)`, owner only. Every field is optional; a missing one stays as it is.

| Field | Value |
|---|---|
| `show` | `off`, `clock`, `number` or `piece` |
| `minutes` | 1 to 60, or 0 until the next day. A new board: `off`, 0 |
| `day`, `goal`, `extra` | the animation for any day, the day that reaches the goal, and days past it: 0 automatic (another one each day, stronger ones for the goal and past it), 255 none, else its number in `firmware/src/checkin_animation.h` + 1. Which numbers a board knows, and how it takes turns: "Celebrations and the count of all days" below |
| `tone` | no longer used: celebrations take the board's own colours, and where the week's light is off or nearly dark, gold beside white days or white beside others. The server still accepts 0 to 3, the board ignores it |
| `hour12` | `true` for a 12-hour clock |
| `piece`, `data` | a name (up to 32 of `a-z 0-9 - _`) and the pictures, always together |
| `try` | `true`: plays this for 10 seconds and keeps nothing |
| `once` | `true`, with `try` and `data`, from firmware 2.3.0: the pictures run through once, without the rest at the start, and the board goes straight back to what it showed. At most 10 seconds; a story ignores it. With today done, a press within 1.5 seconds after its end changes nothing. Older firmware ignores the field. After firmware 2.4.1 the board changes softly to the second picture, waits there 0.7 seconds, plays to the last picture that moves and changes from there straight to what it showed; the days that the pictures hold at both ends are left out |
| `stop` | `true`, alone: ends what plays now |
| `expires_at` | set by the server on `try` and `stop`, 60 seconds ahead |

`data` is base64url without padding: byte 0 is 1; byte 1 the number of pictures, 1 to 32; bytes 2 and 3 the milliseconds per picture, 40 to 2000, low byte first; byte 4 says how they play (below); then 16 colours of 3 bytes, the first one dark; then 84 bytes per picture, 168 lights row by row, two per byte, the first in the high half. At most 2,741 bytes.

| Byte 4 | Meaning |
|---|---|
| bit 0 | fades from one picture to the next |
| bits 1 to 5 | times 2: the seconds the first picture rests before the pictures run through once more, up to 62 (the very first rest is at most 2 seconds) |
| bit 6 | colour 15 is a star: each of its lights glows and dims slowly by itself |
| bit 7 | a story: the pictures are spread over the hours until the board's next day, each fading slowly into the next |

For a story bytes 2 and 3 are the minute of the day it starts (0 to 1439), so that its pictures follow the clock, or 2000: it starts with the check-in. The server's lower limit of 40 applies to both. A story keeps its place over a try-out and over a change of `minutes`. A try-out and the app's preview run a whole story in 8 seconds.

Art shows only while today is done: after each check-in, and at once when a command with `show` arrives on a day that is already done. A press ends it and leaves the day done. A new day, taking the day back, a restart and an update end it too. A friend's flash plays over it, and so does a try-out; both then give way to it again. A press during a try-out ends it; it is today's check-in only if today is not done yet. The app sets `day`, `goal` and `extra` to 0 (automatic), or all three to one animation, which then also plays when the board is full, or all three to 255. The snapshot reports the choice as `settings.art`, without `data`. While the board plays after a check-in it also has `playing_s`, the seconds since the check-in, or since a new choice showed, when the report was made. Art with `minutes` counts from its last start, so also from the end of a try-out or a new length. The owner can make a collection of pieces, of which a random one comes each day. The board still keeps one, and its name says so: `daily_...` for the whole collection, `mix_...` for some of it, with the piece it holds and the numbers of the others in the name (`lib/board-art/mix.ts`). The board and the server treat both as any other name. Once today is done the app sends the next day's piece, without `show`, which today needs the app to be opened; until then the board shows the last one again.

### From one picture to the next (from firmware 2.4.2)

Whatever the board shows next comes the same way: light by light, each one out in its old color, then on in the new one, never through a color between, so it also works at the lowest brightness. A light that is the same in both stays. It takes 1 second when the board changes by itself (art, cheers, a new day, colors or days changed in the app), 0.45 seconds after a press, and 1.8 seconds from the days into the art after a check-in. What comes can already move. Only a check-in and a friend's flash start at once, from the picture that is there. Code: `BoardRenderer::glide`; new states call it, they don't cut.

### Celebrations and the count of all days (`settings.art_caps` 3, firmware 2.4.0)

- A board below 3 knows the numbers 0 to 12 and refuses others, so the app offers those only to boards with 3 or more. A number keeps its meaning for good; new ones go at the end. A board with 3 no longer draws 3, 9 and 10: it plays 13 for 3, and takes turns for 9 and 10. The app still draws them for older boards.
- Automatic, below 3: through the list in its order, by the date. From 3 on: each one once in a round, in an order that changes from round to round, never the same two days running. The date decides, so the app and the board pick the same one without asking each other (`surprise` in `checkin_animation.cpp`, `surpriseAnimation` in `lib/board-art/checkin-animation.ts`). On every 50th day done, automatic plays the day counter at any level.
- The board's log holds 256 days, but the number of all days has no such end. The board counts the days that leave the log and reports `settings.art.older`: `{"before": "2026-04-20", "days": 120}`, 120 days done before April 20. All days are those plus the ones in its log from that date on. A new habit or a restored one starts at 0; a long pause changes nothing. Only a board without power for more than ten weeks can miss some of the days from before that; the server puts it right.
- It can't know days from before firmware 2.4.0 or from before a reset. Once an hour `send_days_before_the_log()` compares its number with `device_day_states` and sends a larger one, at most once a day; never a smaller, because the board can have days the server never got: `{"older": {"before": "2026-04-20", "days": 300}}`, alone in its payload. `before` must be a day in the board's log.

### `apply_board_art` with `nudge`: a friend's nudge

From `settings.art_caps` 2 on. Today's light pulses over the board as it is, until a press. The server sends one command for each new nudge (`play_nudges`), alone in its payload:

`{"nudge": {"id": "...", "until": "2026-12-29T09:00:00Z", "colors": ["ff3296"], "beat_ms": 2800}}`

| Field | Value |
|---|---|
| `id` | the newest nudge, up to 36 of letters, digits, `-` and `_`; may be left out. The same one again after a press on that day doesn't start it again |
| `until` | whole seconds, `Z`: an hour after the board's next day has begun, as a limit. The board ends it by itself with its own next day |
| `colors` | 1 to 4 `rrggbb`, the oldest nudge first; each pulse takes the next one |
| `beat_ms` | from one pulse to the next: 2800 for one friend, 1500 for two, 900 for three, 600 for more. The board keeps to 500 to 10000 |

One pulse: 40% of the time it comes up, 60% it goes out, each along half a cosine; the board lights with the square of it, a screen shows it as it is. `{"nudge": false}` ends it, and a new one replaces the last, after the running pulse. The first press ends it and records nothing; the next press is the check-in. A press within its first 1.5 seconds in sight is the check-in at once, because nobody can have meant the nudge. It also ends once today is done, on the board or from the app, and with a new habit or a restored backup. It survives a restart. Celebrations and flashes play over it, then it goes on. With today done, or `until` an hour away or less, the board answers with a failure.

The snapshot has `settings.nudge` (`id`, `until`) while it blinks, also while something plays over it. After the press `settings.nudge_stopped` is `true` and `settings.nudge_id` names it, until the board's next day or another nudge.

## When the board calls the server (firmware 2.0.0)

Code: `firmware/src/cloud_poll.h`. A board without an account makes no calls at all (AP contract, "Setup without an account").

- Live link (MQTT) up: no command poll. Presence every 60 s. HTTP heartbeat at boot, then every 6 hours.
- Live link down: a command poll every 5 s for 2 minutes after a start, a press, a claim or a command; after that every `Retry-After` seconds of the last answer (default 50, limits 5 to 900) plus up to 5 s at random. Waiting command answers all go out before the next poll, and a changed snapshot goes out before them. For those 2 minutes the board keeps one HTTPS connection open for its calls.
- 429, 5xx or no connection: each kind of call waits twice as long after each failure, up to 5 minutes, shortened by a random amount of up to half. A change on the board goes out at once whatever failed before. The live link starts at 3 s.
- A press goes out as a friend's flash once it has stood for 2 seconds, the time to undo it (5 seconds before firmware 2.3.0).
- `settings.animation_caps` (firmware 2.1.0) is 1 when the board has the twelve newer friend animations: `rearrange`, `plus_one`, `fireworks`, `heartbeat`, `gravity`, `slot_machine`, `black_hole`, `water_drop`, `equalizer`, `snake`, `shooting_stars`, `aurora`. Without it, the database sends the closest older animation instead (`fit_animation_to_board`), and the app doesn't offer them. A board plays `column_wipe` for a name it doesn't know.
- `settings.tz_table` in a snapshot is the version of the board's time zone table.
- `settings.animation_caps` (2.1.0) is `1` on a board that knows the twelve newer friend animations. Send those names only to such a board.
- `settings.local_start_date` (`YYYY-MM-DD`) is the day a board began without an account. The board sends it over HTTPS until one snapshot is accepted, then forgets it. **The server must know the field before any firmware with a server address is released,** or that day is lost.

## Time zones

Board, app and database must agree on the local day: the wall date, minus one day before the reset time. The shared examples are `tests/fixtures/local-days.json`; the board's table comes from `tools/time-zones/generate.mjs`. The board knows every IANA name. Known limits, because a board carries one yearly rule per zone:
- Havana is one hour off until March 2027.
- Gaza and Hebron are right to 2036.
- Morocco's one-hour change during Ramadan is not followed.

The app offers every zone only to a board whose snapshot carries `settings.tz_table`; any other board gets the older short list, so it is never sent a name it does not know. The claim (`p_bootstrap_timezone`) and the account path of the setup page still use the short list for every board.

## Firmware Expectations
- R2 Phase A firmware is built and tested on the host only. It has not run on hardware.
- Create the root secret once, with the radio on, and keep it through factory reset. Never print or send the root or `K`.
- Compute the ID mode once at boot; do not change the Wi-Fi mode to create the identity.
- Claim with `redeem_device_claim_with_identity` and act on each answer as the table above says. An `AO_` board falls back to `redeem_device_onboarding_claim` only when the new RPC returns HTTP 404.
- An `AO_` board enrols with `enroll_device_identity` after an update is confirmed, not before.
- On `broker_login_unavailable`, stay on HTTP polling (see `pull_device_commands` for how often) and ask again no sooner than once an hour.
- Report storage usage in the heartbeat.
- Refuse to install a firmware version below the identity floor once the board has an identity.
- A version with the label `mine` (`2.0.1-mine.1`) is someone's own firmware: the board asks for no updates and answers `begin_firmware_update` with `failed`.
- Support the full wipe gesture (boot hold) and the USB wipe command. The hold loop ends at 10 s while an update awaits boot confirmation.
- On first boot with no Wi-Fi, start AP mode automatically.
- Start AP mode on a boot-time hold of 5 to 10 s, the 5 s runtime hold, or the `enter_wifi_recovery` command (AP contract, "Scope").
- After AP or USB provisioning is accepted (from R5 S3; AP contract, "Keep the new Wi-Fi only after the claim"):
  - save the attempt (candidate network, then the claim, token last)
  - join the candidate; claim only while on it
  - on `claimed`, save the candidate as the network and copy it into the ESP-IDF store; on a final answer, 3 refused passwords, cancel or 20 minutes, go back to the saved network
  - start heartbeat / realtime subscribe path
  - keep fallback command poll enabled for backlog recovery
- During steady state:
  - periodically call heartbeat
  - periodically call `check_device_firmware_release(...)` so the device can discover `available` or `auto_apply` releases even without a queued command
  - fetch or refresh MQTT transport credentials through authenticated HTTPS if none are stored locally
  - process realtime commands immediately when online
  - periodically pull commands only as fallback / backlog recovery
  - ack command results
  - upload runtime snapshots after accepted runtime changes, after reconnect, and when the live connection breaks (what was sent just before may be lost)
  - treat `begin_firmware_update` as a nudge only, then re-check the target over authenticated HTTPS before download or reboot
  - persist the confirmed firmware `release_id` locally after a healthy OTA boot so later release checks and explicit rollback targeting stay aligned with the control plane
  - report OTA progress through `report_device_ota_progress(...)` for `available`, `requested`, `downloading`, `downloaded`, `verifying`, `staged`, `rebooting`, `pending_confirm`, `succeeded`, and terminal rollback or failure states when the network path is available

## Current Implementation Status
- App-side onboarding sessions are implemented.
- Backend claim-session and device sync RPCs are implemented in staging schema.
- The app-side AP payload builder and local endpoint contract are now implemented.
- The app now probes the local AP and can POST the provisioning payload to firmware.
- Firmware v2 now exposes the AP HTTP provisioning endpoints and can persist the local handoff payload.
- Firmware v2 now has claim-redemption, heartbeat, command pull/ack, and runtime snapshot upload plumbing against the cloud RPC surface.
- Firmware v2 now has the first real AddOne product behavior layer on top of that transport: button input, 21-week board state, time service, and board rendering.
- Firmware v2 now also applies `apply_device_settings` commands for the AddOne v1 settings subset and uses ambient brightness at render time.
- Firmware v2 now has a real OTA client path on top of the accepted `T-038` plus `T-039` contracts:
  - periodic `check_device_firmware_release(...)` discovery
  - `begin_firmware_update` command nudges that re-check the control plane before install
  - inactive-slot application-image staging over CA-validated HTTPS
  - local boot confirmation after a `45` second pending-confirm window (`firmware/OTA_SAFETY_CONTRACT.md`)
  - automatic rollback reporting when a provisional image fails to confirm
- A dedicated realtime transport contract now exists for MQTT-based online command delivery, with fallback polling retained for reliability.
- The gateway now handles MQTT command publish plus MQTT ack, presence, day-event, and runtime-snapshot forwarding back into the existing Supabase RPC surface.
- Runtime devices no longer rely on `register_factory_device(...)` as an auth-failure self-heal path; factory registration stays service-role only.
- Runtime snapshots should now use the same realtime lane whenever possible:
  - `device -> MQTT -> gateway -> upload_device_runtime_snapshot(...)`
  - direct device -> Supabase HTTP snapshot upload is fallback only
- `device_runtime_snapshots` must be in the `supabase_realtime` publication or the app can miss live device-confirmed state and fall back to polling.
- The backend OTA control plane now exists:
  - release registry tables are in Supabase
  - `check_device_firmware_release(...)` is the HTTPS eligibility path
  - `report_device_ota_progress(...)` is the durable OTA progress path
  - `begin_firmware_update(...)` plus `device_commands.kind = begin_firmware_update` is the trigger path
- The remaining firmware gap is custom reward asset sync and end-to-end hardware validation.
- Developer testing helpers still exist for manual staging checks, but firmware now owns the intended claim / heartbeat / snapshot runtime path.
- R2 board identity, Phase A: migrations `20261213100000` to `20261213109000`, firmware identity code and host tests, SQL security tests. Live since 2026-12-23. The shipped app (v1.0.2) cannot set up an `AK_` board; that needs a client that binds the session (the R5 app or the setup page).
- Phase B (broker hardening, R4): live since 2026-12-23, and `broker_login_for_self_registered_enabled` is on, so self-built boards have the live connection. Turned off, new boards get no broker login and ask over HTTPS instead: every 5 s for two minutes after a start, a press or a command, otherwise every `idle_poll_seconds`.
