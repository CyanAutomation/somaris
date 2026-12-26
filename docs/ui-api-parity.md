# Dashboard and API action coverage

The dashboard uses the HTTP API for service and device operations. The table maps each dashboard action to its service resource. Paths below are relative to `/api`.

| Dashboard action | HTTP resource |
| --- | --- |
| Discover blinds and inspect service health | `GET /v1/devices`, `GET /v1/diagnostics`, `GET /control/v1/setup-checks` |
| List, enroll, refresh or remove a blind | `GET /control/v1/devices`, `POST /control/v1/devices`, `GET /control/v1/devices/{id}`, `DELETE /control/v1/devices/{id}` |
| Discover available LAN drivers | `GET /control/v1/drivers` |
| Assign or unassign a blind | `PATCH /control/v1/devices/{id}` |
| Open, close, stop, set position, change motor speed or run supervised calibration | `POST /control/v1/devices/{id}/commands`, then `GET /control/v1/commands/{id}` |
| Toggle a blind | `POST /control/v1/devices/{id}/toggle`, then read the returned command |
| Read motor settings | `GET /control/v1/devices/{id}/motor-settings` |
| Review a blind's command timeline | `GET /control/v1/devices/{id}/commands` |
| Review and command a room or all blinds | `POST /control/v1/batches/preview`, `POST /control/v1/batches`, `GET /control/v1/batches/{id}` |
| List, create, rename or remove rooms | `GET` and `POST /control/v1/rooms`, `PATCH` and `DELETE /control/v1/rooms/{name}` |
| Change room appearance or order | `PUT /control/v1/rooms/{name}/presentation` |
| Read activity and queue state | `GET /control/v1/audit-log`, `GET /control/v1/queue` |
| Read, change or reset service settings | `GET` and `PUT /control/v1/settings`, `POST /control/v1/settings/reset` |
| Set up, sign in, change passphrase or sign out | `GET /control/v1/auth`, `POST /control/v1/auth/setup`, `/login`, `/change-passphrase`, `/logout` |
| Request a service restart | `POST /control/v1/service/restart` |
| Export, preview or import portable configuration | `GET /control/v1/config/capabilities`, `GET /control/v1/config/export`, `POST /control/v1/config/preview`, `POST /control/v1/config/import` |
| Preview, enable, pause or check Git sync | `GET` and `PUT /control/v1/config-sync`, `POST /control/v1/config-sync/preview`, `POST /control/v1/config-sync/check` |
| Inspect, configure or reset a simulator | `GET /dev/simulators`, `PUT /dev/simulators/{id}/scenario`, `POST /dev/simulators/{id}/reset` |
| Start or reset a demo session | `POST /demo/session`, `POST /demo/reset` in demo mode only |

## Batch review

Preview with an `action` of `open`, `close` or `stop` and an optional `room_id`. The response supplies `targets`, `ready_targets`, `skipped` reasons and labels. Submit the reviewed `targets` and `expected_ready_targets` with the action and, for a room, its `room_id`. Include a unique `Idempotency-Key` on submission. A `409 batch_scope_changed` means the client must obtain a new preview and review it before submitting again. An empty scope cannot be submitted. The legacy unscoped batch interface remains available.

To restore previous targets, preview `set_position` with a `positions_closed_percent` object mapping each enrollment ID to an integer from 0 to 100. Omit `room_id`. Submit the same map, the complete `targets` list and the reviewed `ready_targets` as `expected_ready_targets`. The service rechecks readiness under its state lock and records the requested positions in the batch. Reusing an idempotency key with a different map returns 409. Each child command carries its own closed-percent target. A write acknowledgement does not confirm movement.

## Client responsibilities

Theme, display mode, navigation, clipboard, downloaded files and installation are browser operations. Portable preview and import return `ui_preferences` when supplied, allowing other clients to apply those preferences locally. The service deliberately does not change another browser's appearance. Exporting clients can include the `ui` object in the portable document. Git sync manages the complete portable service configuration and ignores browser preferences.

Commands are asynchronous. Poll the returned resource and distinguish a write acknowledgement from a position observation. After an uncertain write, obtain a fresh position newer than the command before retrying movement. Device responses expose `movement_reconciliation_required` and the service rejects movement until the observation is available. Stop remains available. Configuration preview and import require the current export ETag, an administrator session and a same-origin request. Service settings controlled by the deployment environment remain locked. See `/docs`, `/openapi.json` or `/openapi.yaml` for the complete contract and error schemas.
