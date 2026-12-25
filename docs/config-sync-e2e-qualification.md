# Disposable Git-controlled sync qualification brief

**Status: planned; not run.** This brief qualifies the service poller in an isolated Somaris image instance. It does not authorize a real-instance deployment or activation.

## Test boundary

- Use a fresh, uniquely named normal-mode Compose project with a persistent disposable volume. Keep its HTTP port bound to loopback and do not attach physical Bluetooth or blind devices.
- Build the disposable image from the reviewed follow-up PR commit and record its image digest. Run that digest; do not use `latest` or a mutable image tag.
- Use an approved public repository containing synthetic portable v2 JSON only. Do not use private repository credentials, real room names/UUIDs, production settings, production volumes, or device/LAN data.
- Complete administrator setup with a disposable passphrase. Keep the service bound to the local test boundary.
- Start with the smallest scope that exercises the needed cases: `log_level` or one synthetic room presentation. Do not select history retention, adapter concurrency, queue limits, simulator controls, or other operational settings for the first pass.

## Qualification sequence

1. **Initial preview and enable:** Pin the initial source URL to an immutable commit. Review every preview field, scope, source SHA-256, service SHA-256, settings revision, configuration digest and management ETag. Enable only that exact preview. Verify the service performs its initial check without a browser session and applies only the selected scope.
2. **No-op:** Repeat a check with unchanged source and local managed projection. Verify `settings.json` and the durable application `state.json` are not rewritten, activity is not duplicated, and sync status advances to up to date (its check timestamp and schedule may change).
3. **Omission:** Publish a new synthetic source version that omits a previously present scoped value or room field. Verify the local value is preserved. Omitted rooms must remain; omission is not deletion.
4. **Mutable ref:** Move a controlled synthetic branch to a reviewed new value. Request **Check now**, wait for the asynchronous result, and verify the new value is applied within scope. Compare with the commit-pinned behavior, which remains on its selected revision until the URL is changed and previewed again.
5. **Managed drift:** Change the same managed field locally after a successful apply, then publish a different source value and check again. Verify Somaris reports `local_conflict`, preserves the local value, and does not silently overwrite it. Verify unrelated unmanaged local values remain unchanged.
6. **Invalid source:** Check HTML (`text/html` and HTML served as `text/plain`), a redirect, malformed JSON, invalid UTF-8, unsupported schema version, unsupported media type and an over-1-MiB response. Verify each fails closed, with no settings/state apply. Confirm redirects are not followed.
7. **Pause:** Start a check, observe `checking`, and pause while the request is outstanding. Verify the result is discarded, no later scheduled poll starts, and the UI reports paused. Repeat if a fast response wins the race; do not treat a completed pre-pause fetch as proof of cancellation.
8. **Restart:** Restart the service with the same disposable persistent volume after enable and after a successful apply. Verify policy, scope and status reload, the worker resumes without a browser, and the next check time is consistent with the 24-hour schedule.
9. **Interrupted apply reconciliation:** If the reviewed build has an approved deterministic fault-injection procedure, interrupt only the disposable service at the apply-intent boundary and restart it. Verify an intended projection is finalized, an unchanged baseline is retried, and a mixed/unknown projection pauses for review. Do not improvise crash timing or claim the two-file settings/state transaction is atomic. Without a controlled fault-injection path, leave this case open and rely only on the existing deterministic reconciliation tests.

## Evidence and stop conditions

Record image digest, fixture commit, selected scope, redacted hashes, request/check timestamps, status transitions, before/after synthetic settings, and logs needed to explain the result. Do not record a pass when the raw source fetch, pause race, or restart case was not observed. Stop and preserve the disposable state if a selected value changes outside scope, a managed conflict is overwritten, an invalid response applies, pause allows a later apply, or restart leaves policy state ambiguous.

After recording evidence, remove only this disposable Compose project and its volume. Real-instance adoption remains a separate approval after this qualification passes.
