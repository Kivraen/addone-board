# AddOne Realtime Gateway

This service bridges:
- Supabase `device_commands`
- the MQTT broker used for online device delivery

It is intentionally small:
- Supabase remains the system of record
- MQTT is the fast delivery lane for online devices
- offline recovery still uses the existing queued-command fallback

## Responsibilities

- watch queued commands in Supabase
- publish them to `addone/device/<hardware_uid>/command`
- receive device-originated MQTT acknowledgements, presence, day events, and runtime snapshots
- forward those MQTT messages back into the existing Supabase RPC surface

## Current Scope

Implemented:
- broker connection
- Supabase service-role connection
- realtime subscription to queued `device_commands`
- publish command payloads to per-device command topics
- startup replay of currently queued commands
- MQTT subscriptions for:
  - command acknowledgements
  - device presence
  - day-state events
  - runtime snapshots
- lightweight duplicate suppression for rapid command republishes
- health endpoint on `GET /health`

Still using existing Supabase RPC path for writes:
- `ack_device_command(...)`
- `record_day_state_from_device(...)`
- `device_heartbeat(...)`
- `upload_device_runtime_snapshot(...)`

That keeps the gateway small, stateless, and aligned with the existing cloud contract.

## Environment

Copy `.env.example` to `.env` and provide:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `MQTT_BROKER_URL`
- optional `MQTT_USERNAME`
- optional `MQTT_PASSWORD`
- optional `MQTT_TOPIC_PREFIX`
- optional `MQTT_QOS`
- optional `COMMAND_QUEUE_POLL_INTERVAL_MS` (defaults to `30000`; realtime is the fast path, polling is only a fallback)

Known AddOne Supabase projects fail closed when paired with the wrong MQTT namespace:
- dev `exampledevprojectref` requires `MQTT_TOPIC_PREFIX=addone-dev`
- prod `ndaxtojifxnvigelapon` requires `MQTT_TOPIC_PREFIX=addone-prod`
- archived legacy beta `exampleoldprojectref` requires `MQTT_TOPIC_PREFIX=addone` and `REALTIME_GATEWAY_ALLOW_LEGACY_BETA=1`

## Code layout

- `src/index.mjs`: process wiring only (clients, realtime channel, health server, timers)
- `src/gateway.mjs`: inbound routing, validation, limits, queued-command replay, command publishing; no import-time side effects, all dependencies passed in (tested in `tests/realtime-gateway-module.test.mjs`)
- `src/limits.mjs`: token bucket, bounded work runner, throttled logger
- `src/health.mjs`: `/health` handler and the rule for starting again (a connection down for `HEALTH_EXIT_AFTER_MS`, 10 minutes; `0` = never); a malformed request target gets 400
- `src/command-queue-queries.mjs`: PostgREST queries for queued commands; `src/admin-port.mjs`: the Supabase surface the gateway uses

## Limits

All optional; defaults in `src/gateway.mjs`. Every limit applies to the offending device only.

- `GATEWAY_MAX_MESSAGE_BYTES` (16384): inbound messages above this are dropped before decoding. The largest real message, a runtime snapshot, is under 3 KB, and the firmware MQTT buffer (12288 bytes) caps anything a board can send.
- `GATEWAY_MAX_COMMAND_BYTES` (12224 = 12288 - 64): budget for an outbound command's topic plus payload. The board's PubSubClient buffer is 12288 bytes and also holds the fixed header (up to 5), the topic length (2) and the packet id (2); 64 bytes covers those. The topic is subtracted per publish, so with the longest prefix (`addone-prod`, 42-byte topic) a payload may be at most 12182 bytes. Larger commands are not published; their ids are remembered (up to 10000) and skipped by replay so they do not hold the device's replay slots. When a command is over the board's real limit (12224 bytes less the topic, whatever this setting says), the gateway also calls `fail_unsendable_device_command(uuid, text)` (migration `20261212108000`) once, which marks it `failed` with a reason if it is still `queued`, so the app stops waiting for it. A command over only a lower configured cap is skipped in memory and stays `queued`. At most 8 such calls run at once; a call over that, or one that fails, forgets the id so a later replay pass reports it again. On a schema without that function the gateway logs it once and relies on the in-memory skip alone; the commands then stay `queued`.
- `GATEWAY_RATE_BURST` (240) and `GATEWAY_RATE_REFILL_PER_MINUTE` (360, so 6/s): two token buckets per device, one for runtime snapshots and one for everything else (acks, presence, events), so a snapshot burst cannot starve the same board's acks. The firmware's snapshot loop tops out at 4/s and a heartbeat goes once a minute, so a board changing state continuously is never throttled.
- `GATEWAY_RATE_MAX_TRACKED_DEVICES` (10000): bound on rate-limit memory (two buckets each).
- `GATEWAY_MAX_IN_FLIGHT` (32), `GATEWAY_MAX_QUEUED` (8192): concurrent Supabase RPCs and waiting messages. A queue entry is a few hundred bytes, so 8192 is a few MB; it absorbs a fleet-wide reconnect of several thousand boards (each sends a heartbeat and at most one waiting snapshot, see below). Waiting work starts round-robin across devices.
- `GATEWAY_MAX_PENDING_PER_DEVICE` (32), `GATEWAY_MAX_RUNNING_PER_DEVICE` (4): one device may have 32 non-snapshot messages running or waiting, of which 4 running, so a device whose RPCs hang never takes every slot.
- Runtime snapshots are latest-wins per device: one RPC running, at most one newer snapshot waiting, and a newer one replaces the waiting one. They are never refused for backlog, because the firmware publishes them at QoS 0 and clears its dirty flag on publish, so a dropped final snapshot would leave the cloud stale.
- A device's newest snapshot whose RPC times out or fails is kept and retried after 1 s, 3 s and 9 s (then given up), unless a newer snapshot arrives first and replaces it.
- `GATEWAY_HANDLER_TIMEOUT_MS` (60000), `GATEWAY_MAX_ORPHANED` (32): a handler that takes longer is aborted (the AbortSignal is passed to the Supabase request). If a request ignores the abort, it frees its slot only while fewer than 32 such orphans exist, so at most 64 RPCs are ever outstanding.
- `GATEWAY_PRESENCE_BATCH_MS` (5000; 0 = one call per report): presence of all boards goes to Supabase in one `device_presence_batch` call (migration `20261222100200`, up to 200 boards each) instead of one `device_heartbeat` per board per minute, because Supabase bills by data sent out and each call costs about 2 KB. The database still checks every board's token. A failed batch is sent once more. On a schema without the function, presence goes one board at a time and the batch is tried again every 10 minutes.
- `COMMAND_REPLAY_PER_DEVICE` (5), `COMMAND_REPLAY_DEVICE_PAGE_SIZE` (100), `COMMAND_REPLAY_MAX_PER_PASS` (200), `COMMAND_REPLAY_MAX_PAGES_PER_PASS` (10): queued-command replay takes at most 5 commands per device per pass, oldest first across devices, and resumes where it stopped on the next pass.
- `COMMAND_REPLAY_PER_ACCOUNT` (20): per-account fairness (R2 Phase B). Anyone can now register boards, so one account with many boards must not crowd out everyone else's commands. The account is the command's `requested_by_user_id`, which `device_commands` already has; migration `20261214100000_r4_*` makes every client insert record the caller there, so an account cannot charge its commands to another.
  - Replay: one account's commands take at most 20 of a pass's 200 slots, across all its boards (both the paged query and the flat fallback). The other boards of an account over its cap are reached on later passes: a command still in its 15 s republish cooldown does not count against the cap, so an account's offline boards cannot hold its online ones back. A board's commands keep their order: once one is held back by the cap, the board's later commands (from any account, or none) wait too.
  - Instant delivery: command-change events are queued under the key `account:<requested_by_user_id>` instead of `device:<device_id>`, so one account's boards share one key's caps (`GATEWAY_MAX_PENDING_PER_DEVICE` 32 waiting, `GATEWAY_MAX_RUNNING_PER_DEVICE` 4 running) rather than getting 32 and 4 per board. A change refused for backlog is picked up by the next replay pass, as before. One person setting up a few boards never comes near 32.
  - Fails open: a command or event without `requested_by_user_id` (system-queued commands, older rows, a payload without the column) is limited per device exactly as before. The published command never includes the account.

### Replay query: check on the dev project before production

Replay uses a PostgREST embed from `devices` to `device_commands!device_commands_device_id_fkey!inner`, with the status filter, order and limit applied per device (`src/command-queue-queries.mjs`, `listQueuedCommandPage`). This query has only been tested against a fake. Before deploying to production, run the dev gateway against the dev project, queue a few commands for two boards, and confirm the log shows no `replay: paged query failed` line and both boards receive their commands.

All three command queries (instant delivery, paged replay, flat fallback) only return commands for boards that have a `device_mqtt_credentials` row (a broker login), selecting just its `device_id`; boards without one poll over HTTPS and are left out. On a schema or permission error from that filter (PostgREST `PGRST1xx`/`PGRST2xx`, Postgres `42501`/`42P01`/`42703`) the gateway switches to the unfiltered queries for the rest of the process, logs `command queries: broker-login filter failed` once, sends it to Sentry and shows `brokerLoginFilter: "fallback"` in `/health`; other errors (network, timeout, 5xx) are handled as before. On the dev project, queue commands for three boards whose ids sort with the one without a credentials row in the middle, and confirm `/health` shows `"ok"`, both outer boards get their commands, and the middle one gets none.

If the paged query errors, each pass falls back to the pre-R1 flat query (oldest queued rows first, capped at `COMMAND_REPLAY_FLAT_FALLBACK_LIMIT`, 5000, so a stale backlog on one device does not hide everyone else) with the per-device cap and round-robin applied in memory. Replay keeps working, but that fallback is less fair against a large backdated backlog. The error is logged and sent to Sentry at most once a minute.

## Run

```bash
npm install
npm run start
```

### Local development

- copy `.env.development.example` to `.env`
- keep `MQTT_BROKER_URL=mqtt://127.0.0.1:1883`
- run against the local broker and the development Supabase project with `MQTT_TOPIC_PREFIX=addone-dev`

### Hosted beta deployment

- copy `.env.beta.example` to your hosted service environment
- use a TLS-enabled managed broker hostname
- point `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `MQTT_TOPIC_PREFIX` at the intended dev or prod target
- deploy this folder as a small long-running Node service
- the simplest default is a small hosted service such as Railway or Render
- do not use the archived legacy beta project unless the task explicitly enables legacy retirement/recovery work

Docker image:

```bash
docker build -t addone-realtime-gateway .
docker run --env-file .env.beta -p 8787:8787 addone-realtime-gateway
```

## Notes

- Use TLS-enabled broker URLs in any real deployment.
- Use a dedicated gateway broker account.
- Device broker accounts should be rendered from `list_active_device_mqtt_credentials()` into the broker password file, with ACLs limiting device topics to that device namespace.
- This service does not replace the cloud contract already in the repo; it accelerates it and forwards device-originated runtime messages back into that same contract.
- It keeps a low-volume queued-command polling fallback active even if the Supabase realtime websocket is degraded.
