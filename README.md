# Somaris

[![Publish Docker image](https://github.com/CyanAutomation/somaris/actions/workflows/publish-image.yml/badge.svg?branch=main)](https://github.com/CyanAutomation/somaris/actions/workflows/publish-image.yml) [![CodeQL](https://github.com/CyanAutomation/somaris/actions/workflows/codeql.yml/badge.svg)](https://github.com/CyanAutomation/somaris/actions/workflows/codeql.yml)

Somaris is a Rust service and API for Wazombi Labs smart blind motors. The initial implementation focuses on telemetry, simulator-backed control, command tracking, and API reliability. The built-in dashboard provides a browser interface for enrollment, blind control, telemetry, and service status.

## Run

```sh
cargo run
```

The service listens on `127.0.0.1:8080` by default. Set `SOMARIS_LISTEN` to choose another address. Two built-in simulators are enabled by default: `Somaris Simulator 1` and `Somaris Simulator 2`, each starting closed at 100% and with independent position, scenario, wireless, travel-rate, and synthetic battery settings. Their names are synthetic and chosen to avoid likely collisions with physical blinds. Both use the hallway profile by default, with 80 ms connection and 72 ms write-response delays, an illustrative travel rate of one percentage point per second, capture-informed RSSI variation, and a synthetic battery sample. Physical discovery and control use the host Bluetooth adapter through `btleplug`; Linux deployments need a working BlueZ adapter and permission to access it. If Bluetooth is unavailable, the HTTP API stays up in a degraded state and retries adapter startup.

Persistent service state is stored in `data/state.json` by default. Service configuration is stored separately in versioned `data/settings.json`. The Settings page reports the effective values, source and environment locks; environment variables take precedence over the settings file, which takes precedence over built-in defaults. Settings changes require an administrator passphrase that you choose. On first start, Somaris logs a one-time setup code; the code is not the passphrase. Enter it on the Settings page to create your passphrase. See [Administrator setup and passphrase recovery](#administrator-setup-and-passphrase-recovery) for the full setup and recovery steps. Settings writes are not exposed through MCP. Settings authentication does not protect blind-control endpoints, so keep the default loopback binding or place the service behind a trusted access boundary before exposing it to other machines.

Recent activity entries are stored with service state and include enrollment, command, batch, simulator, and settings changes. Settings audit details contain setting names only. Telemetry samples are kept in a separate append-only journal at `data/state.history.jsonl` by default, so they do not enlarge every state snapshot. Existing snapshots with embedded telemetry are migrated to the journal on startup. On Unix, these files are restricted to the service account. BLE discovery retains at most 1,024 recent physical devices. At capacity, it evicts the oldest safe entry or removes an un-enrolled ambiguous identity group together, while keeping enrolled candidates. A different peripheral ID cannot create a second fresh candidate for an already observed enrolled identity; it can refresh the identity once the retained observation is stale. Physical devices must be freshly observed and explicitly enrolled. The controller supports open, close, stop, toggle, direct percentage positioning, motor-speed settings, and supervised endpoint calibration. Percentage targets use the V2 motor target characteristic and are expressed as percent closed (0 is open, 100 is closed). Motor speed uses a typed Shade Config setting from 0% to 100%. Before sending a speed change, Somaris reads the standard firmware revision characteristic and requires firmware 2.2.0 or later; `GET /api/control/v1/devices/{id}/motor-settings` reads the firmware and, when supported, the current speed without moving the blind. It reports whether speed readback was skipped for unsupported or unrecognized firmware and returns phase timings on success and BLE failure. It also returns optional, typed read-only fields for local time offset, boot sequence, and sunrise/sunset when reported; those three mappings are reverse-engineered rather than manufacturer-specified. Endpoint calibration is a supervised start, nudge, mark, stop workflow that blocks ordinary movement and survives service restarts. Arbitrary GATT writes are not exposed. Battery voltage is cached from background BA71 reads for enrolled blinds. Foreground Bluetooth commands preempt battery reads across all blinds, and polling waits while physical commands are queued or connecting. Successful reads are refreshed hourly; unavailable reads are retried after five minutes. Battery percentages are estimates derived from voltage.

Set a simulator's `wireless_profile` to `agentlab_realistic` to model deterministic per-command connection delays from 1.44 to 5.24 seconds and write-response delays from 109 to 699 ms. Those ranges come from the small Agentlab run documented in the Bluetooth assessment; each simulator result is still synthetic. Simulated command attempts report connection and GATT-write phase timings. Set its scenario to `pre_write_failure` to inject a one-shot local connection abort before any GATT write; Somaris safely retries that confirmed pre-write failure once for ordinary movement commands. The `outcome_unknown` and `outcome_unknown_not_delivered` scenarios model deterministic delivery and non-delivery cases while both return a non-retryable uncertain command result. `acknowledged_but_stalled` acknowledges the target and holds the synthetic motor until the scenario is set back to `normal`. The simulator controls and optional demo-template `simulator_profile` also set a bounded travel rate (1–10 percentage points per second) and a synthetic battery read outcome and estimated percentage. The default rate is one percentage point per second, or about 100 seconds for full travel. Motor movement uses elapsed time and continues while advertisements are paused. It stops while simulators are disabled or the service is offline; startup and re-enabling reset the model clock so those gaps do not count as travel. `/api/dev/simulators` reports `current_closed_percent` and `target_closed_percent` from the last synthetic advertisement, and separate `motor_current_closed_percent`, `motor_target_closed_percent`, and `motor_stalled` fields from the deterministic synthetic motor model. These simulator values are not physical observations or calibration. Simulators do not advertise motor-speed support because they do not model SOMA firmware or Shade Config readback; endpoint-calibration sequencing remains available as a synthetic workflow.

The Settings page manages browser origins, log level, simulator availability, telemetry history, and queue limits. Adapter concurrency is saved immediately but requires a restart to change the active adapter semaphore. Built-in queue defaults are 1,000 outstanding commands, 32 per device, one adapter operation at a time, a 1-second scan window, and a 120-second queue wait. Advanced deployments can still provide environment overrides; these take precedence and appear locked in the Settings page. BLE scans yield adapter access to queued physical commands. Shorter scan windows increase scan restarts. Command records include `queue_wait_ms`, the time from acceptance until serialized adapter access. After a successful acknowledged motor write, the BLE adapter may reuse that same connection for up to five seconds; it checks connection state and re-verifies the SOMA identity before each subsequent operation, then disconnects on expiry.

### Demo mode and startup configuration

Set `SOMARIS_DEMO_MODE=true` to force the isolated demonstration locally. Demo mode disables physical-device paths and seeds four already-enrolled simulators. The bundled defaults are in [`examples/demo-household-v1.json`](examples/demo-household-v1.json): Living Room — Main Window (75% closed), Living Room — Side Window (50%), Bedroom — Blackout Blind (100%), and Study — Desk Window (25%). A configured startup template can change their names, room records, stable simulator IDs, and initial positions. Positions are percent closed: 0 is open and 100 is closed. The simulator uses its existing movement and command behavior; startup templates do not add unsupported telemetry or fault controls.

The dashboard bootstraps a server-side in-memory session before it loads visitor data. An opaque `HttpOnly`, `SameSite=Strict` cookie keeps each visitor's devices, positions, commands, batches, idempotency records, simulator settings, and activity separate. Cookies are marked `Secure` on HTTPS. Demo mutations also require a same-origin `Origin` header. The cookie is an isolation token, not user authentication; keep public demos behind the intended exposure boundary. The service allows at most 32 sessions, expires sessions after 30 minutes idle, and bounds per-session command and history retention. **Reset demo** restores the selected JSON template and clears that session's activity and command history. A restart expires all sessions. The Cloud Run example in `cloudbuild.yaml` forces demo mode and limits the service to one instance; keep that limit while sessions are process-local.

Somaris can read a separate, versioned startup document from Git or a read-only mounted file:

```sh
# GitHub raw URL; set in .env for the default Compose file.
SOMARIS_STARTUP_CONFIG_URL=https://raw.githubusercontent.com/OWNER/REPO/main/path/somaris-startup-config-v1.json

# Or mount a file read-only in the container and set its container path.
SOMARIS_STARTUP_CONFIG_FILE=/run/somaris/startup.json
```

Set only one source. [`examples/somaris-startup-config-v1.json`](examples/somaris-startup-config-v1.json) and [`schemas/somaris-startup-config-v1.schema.json`](schemas/somaris-startup-config-v1.schema.json) show version 1. The document selects `demo` or `standard` mode and may include the small, declarative demo template. Each device may optionally include a typed `simulator_profile` with its scenario, wireless profile, synthetic battery read state and estimate, and bounded travel rate. Omitting the profile preserves the existing simulator defaults. It cannot set hardware policy, authentication, credentials, application settings, arbitrary network endpoints, or executable behavior. The same validated template is cloned into every isolated demo session and applied on reset.

The URL must use HTTPS on `raw.githubusercontent.com`, contain only safe path segments, and end in `.json`. Somaris fetches the required remote source on every process start with a 15-second timeout, without following redirects, and accepts at most 64 KiB of JSON. The document needs a safe `revision`; there is no timestamp or age limit, so an unchanged revision remains valid as long as the trusted source can be fetched and the document validates. A configured but missing, offline, redirected, untrusted, malformed, oversized, or invalid required source stops startup; Somaris will not silently fall back to standard mode. An invalid optional `demo_template` is reported and replaced by the bundled safe template without changing the document's selected mode.

`SOMARIS_DEMO_MODE=true` remains a local force-demo lock and wins over a document that selects standard mode. With no startup source, existing behavior remains: demo mode is off unless that legacy variable is true. Somaris resolves the configured source before settings, authentication, durable state, adapters, or background workers initialize. Change the Git JSON and restart Somaris to change mode or the session template; there is no dynamic switch. This startup pull is separate from portable configuration sync: when sync is enabled in persistent standard mode, its worker checks immediately and then every 24 hours. That daily worker only handles its approved portable settings and room scope and cannot change app mode, the hardware policy, or the demo template. Demo and in-memory instances do not run persistent config sync. The Settings → System health page and `/api/v1/health`, `/api/v1/ready`, `/api/v1/demo`, and `/api/v1/diagnostics` show active mode, effective physical-hardware capability, startup source type, revision, digest, and template status. The configured URL and mounted path are not returned.

### Cloud testing without hardware

`SOMARIS_HARDWARE_DISABLED=true` is a separate deployment-local safety policy. It works in standard and demo modes and cannot be changed by the Git document. In standard mode it keeps the normal data directory, persistence, administrator setup, and settings authentication while disabling BLE startup/scanning/polling, LAN driver discovery and enrollment probes, physical reads and commands, and replay of queued physical commands. Queued physical commands are persisted as cancelled before startup replay. Simulator operations remain available. Set it in `.env` or use the Compose override in [`examples/docker-compose-hardware-disabled.yaml`](examples/docker-compose-hardware-disabled.yaml):

```sh
SOMARIS_STARTUP_CONFIG_URL=https://raw.githubusercontent.com/OWNER/REPO/main/path/somaris-startup-config-v1.json
SOMARIS_HARDWARE_DISABLED=true
docker compose -f docker-compose.yaml -f examples/docker-compose-hardware-disabled.yaml up -d
```

For a read-only local mount, run the container with `--volume "$PWD/examples/somaris-startup-config-v1.json:/run/somaris/startup.json:ro" --env SOMARIS_STARTUP_CONFIG_FILE=/run/somaris/startup.json --env SOMARIS_HARDWARE_DISABLED=true`. Edit the mounted JSON and restart the service to apply a mode or scenario change.

Settings require the Somaris administrator passphrase, but device-control APIs are not authenticated by Somaris. Keep standard-mode testing on loopback or behind a private ingress/authentication boundary even with hardware disabled. `SOMARIS_HARDWARE_DISABLED` prevents the service from touching blinds; it does not make its HTTP API safe for public exposure. The public Cloud Run deployment in `cloudbuild.yaml` intentionally keeps `SOMARIS_DEMO_MODE=true` and `SOMARIS_HARDWARE_DISABLED=true`, so a Git document cannot switch that service to standard mode. Before testing standard mode on Cloud Run, use a separate deployment with the legacy force-demo variable removed, set hardware-disabled locally, and require private ingress plus an identity-aware access boundary before requests can reach the service. The platform boundary is required because Somaris device-control endpoints do not require a Somaris login. Do not rely on the Git-controlled mode document to enforce local security policy.

## Dashboard

Open `http://127.0.0.1:8080/` after starting Somaris (or use your configured address). In normal mode, add a freshly discovered blind to control it; the add flow lets you assign a room, and the blind details page lets you change or clear it later. The home view labels assigned blinds by room and shows unassigned blinds under **Unassigned** in a shared responsive grid. Rename a room to update all its blinds together; removing a room moves its blinds to Unassigned while preserving each enrollment and its history. When a blind name begins with its room name and a separator, the card shows only the remaining name. Both built-in simulators are available by default, and up to two simulators can be enrolled at a time. In demo mode, the dashboard immediately shows the four pre-enrolled household blinds and a banner explaining that they are simulated. The dashboard explains the simulator limit in normal mode. The dashboard is included in the binary and container and uses the same-origin API. Individual controls include Open, Stop, and Close; the dashboard can also open or close all currently ready enrolled blinds. All-blinds batches are queued sequentially, and the dashboard reports unavailable blinds that were skipped. Compact view keeps per-blind controls to Open, Stop, and Close; percentage positioning remains available in the other views. Position is last-reported telemetry, and a command acknowledgement does not confirm movement. The dashboard displays positions as percent open while the API continues to accept percent-closed targets. Managed-blind and nearby-device lists initially render 24 items and include **Show more** controls for larger lists. Choose Auto, Compact, Mobile, or Desktop from **Settings → This device**; the preference is saved in this browser. Auto selects Compact for small, near-square viewports and keeps touch-first phone landscape in Mobile. The mobile blind card stays on one screen when it fits and scrolls within the screen when space is short. Add `?view=panel` to the URL to pin Panel mode on a kiosk. Use Node.js 26 for UI development and tests; `.nvmrc` selects that major version in local tools and CI. Install the UI tooling and browser with `npm ci` and `npx playwright install chromium webkit`, then run `npm run check:ui` to type-check, compile the browser modules, and run the unit tests. Run `npm run test:service-browser` after building Somaris to exercise Chromium and WebKit against the isolated local service; see [the browser-service integration notes](docs/browser-service-integration.md). The compiled `.mjs` files are checked in because the Rust service embeds them at compile time.

The panel viewport and accessibility behavior covered by dashboard regression tests is specified in [the test contracts](docs/test-contracts.md).

The dashboard is installable as a progressive web app. Its versioned service worker caches only the static app shell; all `/api/*` requests continue to reach Somaris, and live API responses are never stored by the worker. The cached shell can open offline and reports the disconnected state until the service is reachable again. A waiting dashboard update is announced in the notification area. On phones, the Blinds screen focuses on one selected blind at a time so its controls and navigation fit without page scrolling; use the labelled bottom tabs to move between Blinds, Activity, Rooms, and Settings. Choose the display mode and theme under **Settings → This device**; these preferences are saved in this browser, and Auto follows device color and contrast preferences.

Device-control APIs do not require authentication. Service settings and portable-configuration operations require the administrator passphrase, but this does not protect device control. Keep the default loopback binding or put the service behind a trusted access boundary before exposing it.

## API

The HTML API reference is available at `/docs`; the machine-readable contract is served at `/openapi.json` and `/openapi.yaml`. The health, readiness, demo, and diagnostics responses include a read-only `runtime` object with active `mode`, effective `hardware_enabled`, local `hardware_disabled_by_policy`, and startup source metadata. Rooms are first-class persisted records with stable UUIDs, unique case-insensitive names, and support for empty rooms. Each enrollment stores one optional `room_id`; room views list the blinds whose assignment points to that ID. `POST /api/control/v1/rooms` creates an empty room. `GET /api/control/v1/rooms` includes room IDs, names, blind counts, and configured presentation metadata. `PUT /api/control/v1/rooms/{name}/presentation` updates room display order, color, and icon; fields can be cleared with `null`. `PATCH /api/control/v1/rooms/{name}` accepts a room ID or legacy name and renames one record; `DELETE` on that path moves its blinds to Unassigned without removing their enrollments or history. `PATCH /api/control/v1/devices/{id}` accepts `room` or `room_id`, and null clears the assignment. `POST /api/control/v1/devices` accepts an optional `room` or `room_id` during enrollment. Use future scenes for cross-room groups. Portable configuration is available from Settings to administrators. `GET /api/control/v1/config/export` emits saved allowlisted preferences and room records while omitting environment-controlled values, startup mode, startup templates, origins, account data, device addresses, and unknown settings. Preview and import require same-origin requests, an administrator session, and the current export ETag. Import merges room records by stable ID and presentation field, and never imports or changes blind assignments. Ordinary portable import and scheduled configuration sync cannot change runtime mode, the hardware policy, or startup templates. The UI shows changes and restart requirements before applying an import. The batch endpoint accepts optional `targets`, a non-empty list of enrollment IDs; omitting it keeps the existing all-enrolled-blinds behavior. Confirmation-safe room and global batches also send the complete membership in `targets` and the exact ready IDs shown in `expected_ready_targets`, with `room_id` for room scopes. The service rechecks membership and readiness under lock and returns 409 `batch_scope_changed` when either changed after review. Explicit targets and readiness snapshots are recorded on the batch and included in idempotency matching. `GET /api/control/v1/devices/{id}/motor-settings` performs a bounded, serialized read of a physical blind's firmware revision and current speed setting; it does not move the blind and Stop can preempt it. `GET /api/control/v1/audit-log` returns up to 30 recent enrollment, room, command, batch, and simulator changes without extra storage configuration. `GET /api/dev/simulators` lists both simulators. Enrolling a third simulator while two are already enrolled returns HTTP 409 with error code `simulator_limit_reached`; remove one enrollment before retrying. Use `/api/dev/simulators/{id}/scenario` and `/api/dev/simulators/{id}/reset` to configure or reset one simulator; the older `/api/dev/simulator` endpoints continue to target Simulator 1. Control requests require an `Idempotency-Key`; command acceptance is asynchronous, so clients poll the returned command resource. A write acknowledgement does not confirm that a physical blind moved.

### Portable configuration

Portable configuration schema version is independent of the Somaris application version. Current releases export schema v3 and import v1, v2, and v3. V2 introduced allowlisted room presentation (`display_order`, `color`, and `icon`) plus browser appearance preferences (`theme` and `display_mode`); v3 adds the expanded room icon set described in [the room icon vocabulary](docs/room-icons.md). Room presentation is saved by Somaris; appearance preferences are saved in the importing browser. Import merges room presentation by field, so omitted fields keep their current values. Import payloads are limited to 1 MiB and 1,000 room records. Exporting with `?version=1` omits room presentation and browser preferences; `?version=2` includes them only when all selected room icons are representable by the original v2 icon enum. `GET /api/control/v1/config/capabilities` reports the exporter schema, accepted import schemas, and supported features. [`examples/portable-config-v3.json`](examples/portable-config-v3.json) and [`somaris-config-example.json`](somaris-config-example.json) use synthetic names and UUIDs; room names and stable UUIDs from a real home can reveal its layout, so keep real values out of public repositories. Older UI releases may show a general invalid-file message because they predate the version-capability response.

Imports use merge semantics: omitted settings and rooms remain unchanged. Unknown fields are rejected within each schema version. Preview and import continue to require administrator authentication, same-origin requests, and a current export ETag. The configuration preview includes the source schema version and a SHA-256 digest of the validated canonical configuration.

#### Manual preview and import

Manual portable import is operator initiated. An administrator selects a local JSON file or enters a public GitHub raw URL, reviews the preview, then separately applies that reviewed payload with the current export ETag. The browser fetches the raw URL only for that preview and keeps the parsed snapshot for apply, so a branch move cannot silently change the payload after review. Manual preview does not poll the repository later.

#### Git-controlled service polling

Settings also has a separate, **off-by-default** Git-controlled configuration sync. It requires persistent normal-mode storage and an administrator session; demo and in-memory instances cannot fetch or enable it. The server preview accepts only a direct HTTPS URL on `raw.githubusercontent.com`, with a safe path and no credentials, port, query, fragment, redirects, inherited proxy, or private-repository credentials. It uses a 15-second timeout and a streamed 1 MiB cap, then requires strict UTF-8 and a valid portable v1, v2, or v3 document. `text/plain` is accepted only from the validated raw GitHub host, with no charset or a UTF-8 charset; HTML, other media types, malformed JSON, and unsupported schemas remain rejected.

Before enabling sync, the administrator chooses an explicit allowlisted settings/room scope and reviews a fresh server preview. Enable uses the sync-status ETag and rechecks the preview's raw-source SHA-256, normalized service SHA-256, current settings revision and configuration digest. The server fetches again and refuses to enable if the source or local configuration changed since preview. Once enabled, the persistent worker checks immediately and then every 24 hours after a successful check, without an open browser. **Check now** queues a check and reports its asynchronous status. **Pause** disables future polling and application; a fetch already in progress is discarded when the policy revision changes. Re-enabling requires a new preview and approval.

A branch or tag URL is mutable: after opt-in, later checks see its current contents and can apply changes within the approved scope. A commit-pinned URL is immutable and repeatable; update it and preview again to adopt a new revision. Matching source and local managed values are a no-op and do not rewrite configuration. Omitted settings and room presentation fields keep local values, omitted rooms are not deleted, environment-managed settings retain precedence, and browser `ui` preferences stay local. A change to a managed value made locally after sync is detected as a conflict; sync reports it and does not overwrite the local edit. Unmanaged local edits are preserved.

Room names and stable UUIDs may disclose a home's layout. The sample uses synthetic values; do not publish real names or UUIDs. Portable files do not carry credentials, origins, device addresses, enrollments, assignments, history records, or commands. Scope still matters: service settings such as history retention, queue limits and adapter behavior can affect operation. Review the exact scope and each preview for every instance. Settings marked `pending_restart` need an operator restart; sync never restarts the service automatically.

The apply intent and managed projection are persisted so startup can reconcile many interrupted applies. The settings and service-state files are still not one crash-atomic transaction. On restart, a matching applied projection is finalized, an unchanged baseline is marked for retry, and a mixed or unknown projection pauses sync for review. This reduces ambiguity but cannot guarantee that every audit side effect was committed exactly once. Keep a normal backup and use a new preview to recover; a Git revert applies explicit values and does not restore deleted resources or history.

### LAN driver integrations

`GET /api/control/v1/drivers` lists registered provider IDs. To enroll a driver-backed blind, `POST /api/control/v1/devices` with `label`, `driver_id`, and provider-specific `driver_config` instead of `observed_device_id`. The built-in `shelly_cover` driver supports Shelly Gen 2 Cover components:

```json
{
  "label": "Office Shade",
  "driver_id": "shelly_cover",
  "driver_config": {
    "base_url": "http://192.168.1.20",
    "component_id": 0
  }
}
```

Enrollment probes the configured endpoint and rejects duplicate devices. Shelly `Cover.Open`, `Cover.Close`, `Cover.Stop`, `Cover.GoToPosition`, and `Cover.GetStatus` map to the standard command and observation contract. Position values are converted to percent closed (0 is open, 100 is closed); position control is advertised only when the device reports that it is calibrated. Managed-device reads refresh integrated state with a five-second per-device cache and bounded concurrent polling. Commands use the existing queue, idempotency key, and status resource; an RPC success means device acceptance, while a timeout after sending is reported as an unknown outcome.

The `shelly_rgbw_pm_light` driver supports the Shelly Plus RGBW PM in its `light` profile. Configure one of its four Light outputs (`component_id` 0–3) as the blind endpoint:

```json
{
  "label": "Office Shade",
  "driver_id": "shelly_rgbw_pm_light",
  "driver_config": {
    "base_url": "http://192.168.1.21",
    "component_id": 0
  }
}
```

The **Add a blind** screen also supports manual LAN enrollment for both built-in Shelly drivers. Choose the Shelly profile, enter its IP origin and component ID, then give the blind a display name and optional room. The service probes the endpoint during enrollment; you do not need to add each device to a `.env` file.

Set the Shelly device to `light` profile before enrollment. The driver probes `Light.GetStatus`, controls the output with `Light.Set`, and uses `Light.DimStop` for Stop. Brightness is percent open: 0% or output off is closed, and 100% is open; Somaris reports the inverse percent-closed value. The driver uses the same private-address validation, enrollment limits, polling cache, command queue, and failure handling as `shelly_cover`.

`base_url` must be a bare HTTP(S) IP origin in a private IPv4 range (`10/8`, `172.16/12`, or `192.168/16`) or IPv6 unique-local range (`fc00::/7`). Public, loopback, link-local, and DNS addresses, paths, and credentials are rejected. `SOMARIS_LAN_DRIVER_ALLOWED_ORIGINS` is no longer read, so you do not need to set it. HTTPS certificate verification remains enabled, redirects are not followed, and enrollment is limited to 32 LAN devices and four concurrent probes. The private-range check can still reach any private service accessible from the host; because the service API has no authentication, keep it on loopback or a trusted network boundary.

Provider implementations use the `BlindDriver` contract in `src/integration.rs` and are registered in `DriverRegistry::with_builtins`; they implement the normalized commands and return normalized observations without adding vendor-specific control endpoints. Provider configuration is persisted with the enrollment, so it must contain no credentials. Authentication and a credential store are not implemented yet; an authenticated Shelly device cannot be enrolled.

Physical managed-device entries include `gatt_readiness`, a summary of the most recent retained command outcome and last acknowledged GATT write. Command records are retained for up to 24 hours, subject to the 1,000-record journal cap. This is historical evidence with timestamps, not a live connection probe: `availability: "ready"` still means only that a unique recent advertisement was observed. `/api/v1/ready` reports adapter availability. Command resources retain each execution attempt's phase, duration, write state, and stable failure details, including `failure_cause` values such as `connection_timeout` and `connection_aborted_by_local`; raw host error text is not exposed by the API. Somaris allows one automatic retry after a confirmed connection or service-discovery failure before a write. Connection setup is bounded to 8 seconds on the first movement attempt and 10 seconds on recovery; Stop uses 4 seconds on its first connection attempt and 8 seconds on recovery. Read-only connections remain bounded to 6 seconds. A locally aborted connection retries after a longer class-specific bounded backoff (375–750 ms on the first retry) without yielding to a full scan window; other eligible failures yield the adapter to scanning for one bounded scan window before backoff. Repeated confirmed failures increase the delay. The next attempt rechecks advertisement freshness and identity. A 45-second execution deadline bounds physical attempts, scan refresh, and backoff; queue wait has its own timeout. Durable state logs include the operation name, serialization time, durable-write time, and total time; writes taking at least 500 ms are logged as warnings. After Stop or deadline cancellation, Somaris gives adapter cleanup up to 10 additional seconds before finalizing the command. If the GATT write may have started, timeout is `outcome_unknown` and must be reconciled against telemetry before another command. Stop cancels queued movements and can preempt an in-flight movement only until its GATT write starts; after that it remains serialized behind the movement.

Live API responses are not stored by shared caches. Conditional reads use private revalidation with ETags, and the built-in HTTP and MCP clients reuse an ETag response when the data has not changed. The static API reference is cacheable for one hour and returns an ETag. The recent-activity endpoint returns up to 30 entries newest first. When the optional telemetry history is enabled, new samples are appended and synced in batches; the retained history is compacted periodically.

### MCP

Somaris also provides a local stdio MCP server. Keep the HTTP service running, then configure an MCP client to launch `somaris mcp`. The MCP process forwards tool calls to the HTTP service, so it shares its device observations, queue, and persistent journal without starting a second Bluetooth scanner. `SOMARIS_API_URL` selects the API base URL and defaults to `http://127.0.0.1:8080`; it can point to another Somaris service on a trusted LAN.

The MCP tools expose health, readiness, device discovery, recent activity, optional telemetry history, enrollment and room management, open/close/stop/percentage-position/toggle commands, selected or all-device batches, and command status. The `somaris://api/openapi.json` resource provides the live machine-readable HTTP contract. Mutating control tools require a caller-provided idempotency key where the API accepts one. Commands return asynchronously; use the returned command or batch ID with the corresponding status tool. A write reported as possibly sent must be checked against telemetry before retrying. Simulator configuration is intentionally not exposed through MCP.

The control API and MCP tools do not authenticate callers. This deployment is intended for a trusted LAN; keep the service behind the network boundary you trust. CORS does not authenticate MCP or HTTP clients.

## Container image

The GitHub Actions workflow tests pull requests targeting `main` and audits `Cargo.lock`. When image inputs change, it builds the Docker image for `linux/amd64` on the pull request without publishing. Pushes to `main` continue to run tests and the dependency audit, and publish both architectures only when image inputs change. Published images use `cyanautomation/somaris:latest` and a commit tag with SBOM and provenance attestations. Docker selects the matching image automatically, so a Raspberry Pi running 64-bit Raspberry Pi OS can use the regular `docker pull cyanautomation/somaris` command. 32-bit Raspberry Pi OS (`linux/arm/v7`) is not currently supported.

```sh
docker pull cyanautomation/somaris
```

```sh
docker run --detach \
  --name somaris \
  --publish 127.0.0.1:8080:8080 \
  --volume somaris-data:/data \
  cyanautomation/somaris:latest
```

The container listens on port `8080` and stores persistent service state in `/data`. Docker runs `somaris healthcheck`, which derives its local health URL from `SOMARIS_LISTEN` and checks `/api/v1/health`. This is a liveness check: Bluetooth can be degraded while the container is healthy. Use `/api/v1/ready` to monitor Bluetooth adapter availability. Docker's health status alone does not restart an unhealthy container.

On Linux hosts where Somaris will use physical Bluetooth, complete the host-side checks in [Linux Bluetooth with Compose](#linux-bluetooth-with-compose) before starting the service. Demo mode does not use Bluetooth.

For a local Compose setup, start the service without creating a `.env` file:

```sh
docker compose up -d
```

The API is available at `http://127.0.0.1:8080` by default, and a named volume retains service state, settings, and recent activity across container restarts. No `.env` file is needed for the default setup. Copy `.env.example` only to change the published host address/port or D-Bus directory. Compose passes an optional `.env` file into the container as an escape hatch for deployment-specific overrides. For example, `SOMARIS_DEMO_MODE=true` runs the isolated demo; demo sessions remain process-local and are not stored in the data volume. The optional `env_file` entry requires Docker Compose v2.24.0 or newer. On first start, follow the setup steps below to get the one-time code and choose your passphrase. Demo mode exposes settings read-only and does not register settings write routes.

### Administrator setup and passphrase recovery

The setup code and administrator passphrase are different:

- **Setup code:** a one-time code printed in the service logs while administrator setup is incomplete. It authorizes you to create a passphrase. If setup is still incomplete when Somaris restarts, it generates a new code.
- **Administrator passphrase:** a passphrase of 10 to 256 Unicode characters that you choose on the Settings page. Symbols, numbers, and mixed case are optional. Somaris never prints or stores it as plain text; only an Argon2 password hash is saved. You can change it from Settings while signed in. You cannot recover a forgotten passphrase from the logs or the hash.

For initial setup, read the service logs and enter the current setup code on the Settings page. Then choose your administrator passphrase:

```sh
docker compose logs somaris
```

If you forget the passphrase, reset the administrator credential. This does not clear your other service data or settings. Compose restarts the service, and the new setup code appears in its logs:

```sh
docker compose exec somaris somaris auth reset
docker compose logs -f --since=1m somaris
```

Enter that new code on the Settings page and choose a replacement passphrase. If you run the log command more than a minute after the reset, use `docker compose logs somaris` to include older log entries. To clear file-based settings separately, run `docker compose exec somaris somaris settings reset`; environment variables still take precedence over those file settings.

The setup code is logged at warning level. If it does not appear, check that your `RUST_LOG` setting allows warnings. For example, set `RUST_LOG=warn` in `.env`, recreate the service with `docker compose up -d --force-recreate somaris`, and check the logs again. Always use the code from the latest startup.

### Linux Bluetooth with Compose

Do these checks on the Docker daemon host before the first `docker compose up -d` when using physical Bluetooth. The image runs as UID `10001` (user `somaris`). With standard rootful Docker and no user namespace remapping, BlueZ and the system bus see that same UID. Some D-Bus policies require the host to resolve it to a local account.

Check whether the image UID and account name are already assigned, and whether the `nogroup` group exists:

```sh
getent passwd 10001
getent passwd somaris
getent group nogroup
```

If both `getent passwd` commands return no entry, and UID `10001` is not reserved for another purpose on the host, create a locked, non-login account for Somaris. This keeps the container running as a non-root user and preserves the image's `/data` ownership:

```sh
sudo useradd --system --uid 10001 --gid nogroup --no-create-home \
  --home-dir /nonexistent --shell /usr/sbin/nologin somaris
getent passwd 10001
```

If `nogroup` does not exist, use an existing unprivileged group for `--gid`. Do not create a duplicate or reuse an unrelated account if the name or UID is already assigned; confirm that the identity used by the container is allowed by the host's D-Bus and BlueZ policies instead. With rootless Docker or user namespace remapping, determine the actual host-visible UID and its access rules; do not assume it is `10001`. Agentlab's BlueZ policy rejected UID `10001` until a matching host account existed, while other hosts may have different D-Bus and BlueZ policies.

Also confirm that the host system bus and BlueZ are running and that the adapter is visible, powered, and not blocked:

```sh
test -S /run/dbus/system_bus_socket
systemctl is-active dbus bluetooth
bluetoothctl list
rfkill list bluetooth
bluetoothctl show
```

If rfkill reports a Bluetooth soft block, clear it with `sudo rfkill unblock bluetooth` and check again.

If `SOMARIS_DBUS_DIR` is set to a non-default directory, check that directory's `system_bus_socket` instead.

Compose mounts the host's `/run/dbus` directory read-only into the container. The directory must already exist on the Docker daemon host; Compose will not create it. Set `SOMARIS_DBUS_DIR` in `.env` if the socket is in another directory. The read-only mount protects files; D-Bus messages are still subject to host policy and the container's host-visible identity. Docker Desktop runs its daemon in a Linux VM, so a desktop computer's native Bluetooth adapter is not made available by this mount.

The Settings page's Setup checks can confirm that the socket path is visible inside the container, but cannot verify host-side UID resolution or D-Bus authorization. A visible socket alone is not proof that Somaris can use BlueZ. Avoid running the container as root or granting privileged mode merely to access BlueZ.

The simulator can remain enabled while physical devices are tested; simulated devices are identified separately in the API.

Check `docker compose logs somaris`, `/api/v1/health`, and `/api/v1/ready` when diagnosing startup. A healthy scanner shows adapter availability, not proof that a blind can connect or accept commands. Use the managed-device `gatt_readiness` summary and command attempt history to distinguish fresh advertisements from recent GATT outcomes. Verify discovery, enrollment, GATT reads, and a supervised movement and stop with a physical blind. A write acknowledgement confirms the GATT response only; compare position telemetry to verify movement. If a write's outcome is uncertain, check telemetry before retrying. If BlueZ or D-Bus restarts, check readiness and logs for recovery; recreate the container with `docker compose up -d --force-recreate` if it does not reconnect. Restarting the host system bus can affect other services.

For simulator-only use on a host without `/run/dbus`, create an empty directory accessible to the Docker daemon, set `SOMARIS_DBUS_DIR` to its absolute path in `.env`, and start Compose normally. Somaris will serve the simulator but report Bluetooth as degraded and retry adapter startup. The directory must be available to the daemon, including through Docker Desktop file sharing when applicable. The standalone `docker run` example above has no D-Bus mount and is likewise simulator-oriented.
