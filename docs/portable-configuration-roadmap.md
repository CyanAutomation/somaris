# Portable Configuration

## Goal and data boundary

Let an administrator review and apply a portable Somaris configuration from a local JSON file or a public GitHub raw URL. Validate the entire document before writing service state, keep imports predictable across releases, and never let configuration import issue blind commands.

Room names are non-sensitive and are included in exports. The format also includes stable room UUIDs, allowlisted service preferences, room presentation fields, and optional browser appearance preferences. It excludes credentials, administrator data, origins, device addresses, enrollments, blind assignments, history, and arbitrary device operations. Environment-managed settings are omitted from export and left unchanged during import.

## Implemented behavior

- Schema v1 remains a strict frozen format with `format`, `version`, `settings`, and room `id`/`name` records.
- Schema v2 is the default export. It adds room presentation (`display_order`, an allowlisted `color`, and an allowlisted `icon`) and browser preferences (`theme` and `display_mode`).
- Current Somaris imports v1 and v2. It normalizes both to one internal model and rejects unsupported schema versions before mutation with a message that lists supported versions.
- `GET /api/control/v1/config/capabilities` reports the current export version, supported import versions, and supported features. Export accepts `?version=1` for an older Somaris release; that compatibility export omits all v2 fields.
- Settings and room records merge. Omitted settings and room presentation fields stay as they are, omitted rooms remain, and imports never edit room assignments or device records.
- Service settings and room presentation are persisted by Somaris. Browser theme and display mode are applied by the importing browser after the service transaction; the UI reports when those browser-local preferences could not be saved.
- The preview identifies the source schema, a normalized configuration SHA-256, settings changes, rooms added or renamed, room presentation field changes, environment-managed values skipped, and restart requirements.
- Imports require the administrator session, same-origin request, current export ETag, and successful persistent storage. Invalid documents are rejected before the service changes state.
- A public GitHub raw URL can be fetched only after the administrator requests preview. The browser accepts HTTPS URLs on `raw.githubusercontent.com`, requires a repository path, rejects credentials/query/fragment, redirects, HTML responses, and files over 1 MiB, and applies a 15-second request timeout. It omits browser credentials and referrers. The fetched parsed configuration is retained for apply, so a branch moving after preview cannot change the payload that is applied. Commit-pinned URLs are recommended for repeatable configuration.
- Private-repository credentials and automatic synchronization are not supported. Somaris does not fetch arbitrary server-side URLs.

## Schema compatibility across Somaris releases

The top-level `version` is the configuration schema version. It is independent of the Somaris application release number. A release advertises supported schemas through the capability endpoint.

| Somaris importer | Accepted schemas | Default export |
| --- | --- | --- |
| Existing v1-only release | v1 | v1 |
| First release with v2 support | v1 and v2 | v2; v1 can be selected |
| Future release with v3 | v1, v2, and v3 while their converters are supported | v3; an older schema can be selected where available |

Compatibility rules:

1. Keep each released schema strict and frozen. A new portable field requires a new schema version, even when the field is optional, because older strict readers reject unknown fields.
2. Normalize accepted schemas before preview and apply. A failed conversion must not partially change state.
3. New releases keep importing older formats while the converter remains small and safe. Publish a deprecation policy before removing an importer.
4. A reader rejects a newer unsupported schema before mutation and reports the schemas it accepts. An older v1-only UI may show its generic invalid-file message because it predates the capability endpoint.
5. An older compatibility export must show which newer fields it omits. The v1 export currently omits room presentation and browser preferences.
6. Keep compatibility tests for each supported schema, unsupported future versions, strict unknown-field rejection, environment overrides, stale ETags, and failed persistence.

## Non-sensitive configuration scope

Current low-risk, portable fields are:

- Allowlisted service preferences such as log level, simulator enablement, history options, queue bounds, adapter concurrency, scan window, and queue wait timeout. Values remain validated and bounded; environment overrides take precedence.
- Room names and stable room UUIDs.
- Room display order and the fixed room color/icon vocabularies.
- Browser theme and display mode, stored on the importing browser.

Keep these fields out of portable configuration: credentials, administrator state, allowed origins, network addresses, hardware identity, enrollment IDs, assigned device membership, unrestricted adapter or motor parameters, and movement instructions.

Simulator test presets remain a possible later addition. If added, they must be explicitly test-only, separate from physical device records, and unable to enroll or move physical blinds. Replace semantics are also deferred: imports currently merge only. A replace mode would need a preview that lists every reset and deletion plus explicit confirmation.

## GitHub repository use

Store the JSON file in a public repository and copy its direct raw URL into Settings. Pin the URL to a commit hash for a stable reference, for example:

```text
https://raw.githubusercontent.com/OWNER/REPOSITORY/COMMIT/config/somaris.json
```

Keep one reviewed configuration as the repository source of truth. Preview the file on each Somaris instance and review the destination-specific preview, because environment-managed values can differ between services. The URL is fetched only when the operator asks to preview; Somaris does not poll or follow repository changes automatically.

## Remaining follow-up

1. Add release notes with the first Somaris application release that supports v2 and the matching capability response. This repository identifies config schemas by wire version, not by an application version.
2. If broader browser import coverage is desired, verify the flow with a real public commit-pinned file from a browser on an ordinary Somaris origin. Unit tests cover request options, URL rejection, content type and response limits, and stable preview/apply payloads; browser policy can vary by host browser and network.
3. Consider additional local UI preferences only after deciding whether each belongs in browser scope or service scope. Treat any future portable field as a new schema version.
4. Revisit simulator presets, private repository access, replace mode, and synchronization as separate features with explicit security and conflict policies.
