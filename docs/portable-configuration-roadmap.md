# Portable Configuration

## Goal and data boundary

Let an administrator review and apply a portable Somaris configuration from a local JSON file or public GitHub raw URL. A separate opt-in service policy can poll a public raw URL for scoped updates. Validate the entire document before writing service state, keep imports predictable across releases, and never let configuration import or sync issue blind commands.

Room names and stable room UUIDs are included in portable files and can reveal a home's layout; treat real values as potentially sensitive. The format also includes allowlisted service preferences, room presentation fields, and optional browser appearance preferences. It excludes credentials, administrator data, origins, device addresses, enrollments, blind assignments, history, and arbitrary device operations. Environment-managed settings are omitted from export and left unchanged during import.

## Implemented behavior

- Schema v1 remains a strict frozen format with `format`, `version`, `settings`, and room `id`/`name` records.
- Schema v3 is the default export. It retains v2 room presentation (`display_order`, an allowlisted `color`, and an allowlisted `icon`) and browser preferences (`theme` and `display_mode`), and adds the expanded room icon vocabulary.
- Current Somaris imports v1, v2, and v3. It normalizes each strict schema to one internal model and rejects unsupported schema versions before mutation with a message that lists supported versions.
- `GET /api/control/v1/config/capabilities` reports the current export version, supported import versions, and supported features. Export accepts `?version=1` for older Somaris releases; v1 omits room presentation and browser appearance. Export accepts `?version=2` when the current room icons fit its original icon enum; otherwise it returns a conflict explaining that v2 cannot represent the current room appearance.
- Settings and room records merge. Omitted settings and room presentation fields stay as they are, omitted rooms remain, and imports never edit room assignments or device records.
- Service settings and room presentation are persisted by Somaris. Browser theme and display mode are applied by the importing browser after the service transaction; the UI reports when those browser-local preferences could not be saved.
- The preview identifies the source schema, a normalized configuration SHA-256, settings changes, rooms added or renamed, room presentation field changes, environment-managed values skipped, and restart requirements.
- Imports require the administrator session, same-origin request, current export ETag, and successful persistent storage. Invalid documents are rejected before the service changes state.
- Manual URL import is browser initiated: the administrator asks for a preview, reviews the parsed snapshot, then applies it with the current export ETag. The browser request excludes credentials and referrers. A later branch move cannot change the already reviewed apply payload.
- Git-controlled service sync is a separate server-side feature, disabled by default. It is available only with persistent storage in normal mode. The server accepts a direct HTTPS raw GitHub URL on the exact `raw.githubusercontent.com` host, with a safe path and no credentials, explicit port, query or fragment. It does not follow redirects or use inherited proxies. Private-repository credentials and arbitrary server-side URLs are unsupported.
- Both paths keep the 1 MiB limit, strict UTF-8 and v1/v2/v3 schema validation. The server transport accepts JSON media types and `text/plain` only for the validated raw GitHub host; for plain text it accepts no charset or `charset=utf-8`. HTML and unsupported media types remain errors. JSON parsing and schema validation still reject HTML returned under a plain-text header.
- The portable configuration example is synthetic, with placeholder room names and UUIDs. A real room name or stable UUID may disclose home layout; do not put real values in a public repository.

## Schema compatibility across Somaris releases

The top-level `version` is the configuration schema version. It is independent of the Somaris application release number. A release advertises supported schemas through the capability endpoint.

| Somaris importer | Accepted schemas | Default export |
| --- | --- | --- |
| Existing v1-only release | v1 | v1 |
| First release with v2 support | v1 and v2 | v2; v1 can be selected |
| Current release with v3 support | v1, v2, and v3 | v3; v1 or representable v2 can be selected |

Compatibility rules:

1. Keep each released schema strict and frozen. A new portable field requires a new schema version, even when the field is optional, because older strict readers reject unknown fields.
2. Normalize accepted schemas before preview and apply. A failed conversion must not partially change state.
3. New releases keep importing older formats while the converter remains small and safe. Publish a deprecation policy before removing an importer.
4. A reader rejects a newer unsupported schema before mutation and reports the schemas it accepts. An older v1-only UI may show its generic invalid-file message because it predates the capability endpoint.
5. An older compatibility export must explain its limits. V1 omits room presentation and browser preferences; v2 cannot represent the expanded v3 room icon set.
6. Keep compatibility tests for each supported schema, unsupported future versions, strict unknown-field rejection, environment overrides, stale ETags, and failed persistence.

## Configuration scope and privacy

Current low-risk, portable fields are:

- Allowlisted service preferences such as log level, simulator enablement, history options, queue bounds, adapter concurrency, scan window, and queue wait timeout. Values remain validated and bounded; environment overrides take precedence.
- Room names and stable room UUIDs, which may be sensitive when they identify a real home layout.
- Room display order and the fixed room color/icon vocabularies. V3 icon IDs are `home`, `rooms`, `activity`, `service`, `display`, `bedroom`, `living_room`, `kitchen`, `bathroom`, `office`, and `entryway`.
- Browser theme and display mode, stored on the importing browser.

Keep these fields out of portable configuration: credentials, administrator state, allowed origins, network addresses, hardware identity, enrollment IDs, assigned device membership, unrestricted adapter or motor parameters, and movement instructions.

Simulator test presets remain a possible later addition. If added, they must be explicitly test-only, separate from physical device records, and unable to enroll or move physical blinds. Replace semantics are also deferred: imports currently merge only. A replace mode would need a preview that lists every reset and deletion plus explicit confirmation.

## Manual preview and service polling

Manual portable preview remains a one-time operator action. It does not save a polling policy. For a browser URL import, the preview and apply use a retained parsed snapshot plus the current export ETag.

The service poller is off by default and cannot run in demo or in-memory mode. Its preview is fetched by Somaris and includes the exact source URL, raw source SHA-256, normalized service SHA-256, settings revision, configuration digest and management revision. Enable requires the sync-status ETag in `If-Match`. The server fetches the source again and compares its digests and the current local revision/digest before saving approval. A stale source, changed local configuration or local conflict blocks enable.

Sync covers all portable allowlisted service settings and room configuration together. Browser theme/display preferences remain local. Environment-managed settings keep precedence. Omitted values remain unchanged. The API accepts a legacy scope only when it contains the complete portable configuration on preview or enable. Previously enabled policies with a partial scope pause after recovery of any pending write and require a new preview and approval. A remote document cannot set its source URL, enable policy or change the local approval. The source URL and sync policy are stored in local sync state.

After enable, the service worker runs an initial check and, after success, schedules the next check 24 hours later. Checks run without a browser session. **Check now** queues one asynchronous check and requires the current management ETag. **Pause** disables the policy, clears approval and the scheduled time, and invalidates any in-flight result; starting again requires a new server preview. Transient network and upstream 429/5xx failures use bounded retries; invalid content and local conflicts stop automatic retries until an administrator reviews or requests another check.

Mutable branch and tag refs expose their current contents to future opted-in checks. A branch update can be applied when the managed projection is conflict-free. A commit-pinned URL always names the same Git revision and is the repeatable choice. Changing a pinned revision requires a new preview and enable. A matching source and managed local projection is a no-op and does not rewrite application settings or durable application state. Sync status and next-check metadata still advance. Omitted fields preserve their existing values and omitted rooms are not deletions.

If a field supplied by Git changes locally after the last successful sync, the entire apply stops for conflict review, even when other fields changed upstream. Unmanaged local changes are preserved. Review the conflict before resuming. Settings marked `pending_restart` still require an operator restart, and sync never restarts Somaris automatically.

The service persists an apply intent before the settings/state transaction so startup can reconcile its managed projection. If the projection matches the intended result, startup records the apply and resumes the schedule. If it still matches the previous baseline, the apply is marked for retry. A mixed or unknown projection disables the policy and records a paused outcome for review. The settings and state files are not one crash-atomic transaction, so reconciliation cannot make every write or audit side effect exactly-once. Keep a backup; rollback through Git applies explicit values and does not restore removed resources or history.

For a disposable image-based trial, see [the qualification brief](config-sync-e2e-qualification.md). No real instance is qualified by unit tests or image publication alone.

## GitHub repository use

Store the JSON file in a public repository and copy its direct raw URL into Settings. Pin the URL to a commit hash for a stable reference, for example:

```text
https://raw.githubusercontent.com/OWNER/REPOSITORY/COMMIT/config/somaris.json
```

Keep one reviewed synthetic configuration as the repository source of truth. Review the destination-specific preview on each instance because environment-managed values and local baselines differ. Use a commit-pinned URL when you want stable, repeatable configuration. Use a mutable branch or tag only when you deliberately want an enabled service policy to observe later updates within its approved scope. All source files must be public; private repositories and credentials are unsupported. The sample at [`examples/portable-config-v3.json`](../examples/portable-config-v3.json) uses fake UUIDs and example room names. Do not replace them with real household data in a public repository.

## Remaining follow-up

1. Qualify the real public synthetic v3 example with the exact production reqwest client and authenticated server-preview route from its immutable raw GitHub URL. Deterministic transport and server-preview regressions exercise the checked-in v2 sample body with both `text/plain` and `text/plain; charset=utf-8`; add the equivalent v3 sample case when qualifying the new release. The current Cloud guest cannot resolve `raw.githubusercontent.com` for the production client's direct no-proxy request, including outside-sandbox retry; this live-source gate remains open.
2. Run the separate disposable image trial in [the qualification brief](config-sync-e2e-qualification.md), including restart reconciliation, omission, managed drift, no-op, invalid source, and pause during a fetch. Use a reviewed image digest and only synthetic public data.
3. Add release notes with the first Somaris application release that supports v3 and the matching capability response. This repository identifies config schemas by wire version, not by an application version.
4. Consider additional local UI preferences only after deciding whether each belongs in browser scope or service scope. Treat any future portable field as a new schema version. Simulator presets, private repositories, replace mode, and fleet-wide rollout remain separate work.
