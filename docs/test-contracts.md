# Test contracts

These stable identifiers link regression tests to the behavior they protect. They describe observable behavior; CSS values and component class names remain implementation choices.

## Dashboard

- **UI-PANEL-01 — Panel card layout:** At a 480 CSS-pixel viewport width, panel mode places blind cards in two columns. Each blind command control and each all-blinds command control has a target at least 44 CSS pixels high.
- **UI-PANEL-02 — Panel viewport use:** Panel mode keeps the top bar visible while the blind list scrolls within the available viewport. The document itself does not gain vertical scrolling from the panel content.
- **UI-PANEL-03 — Narrow panel layout:** Below 360 CSS pixels, panel cards stack in one column, the all-blinds controls stack above their actions, and the page has no horizontal overflow. Command targets remain at least 44 CSS pixels high.
- **UI-PANEL-04 — Square desk panel fit:** At 480×480 CSS pixels, up to four panel cards, their per-blind controls, and all-blinds controls fit in the panel viewport without scrolling. Compact notices retain their full accessible description. Every interactive button, including topbar actions, has a target at least 44×44 CSS pixels.
- **UI-PANEL-05 — Compact demo panel:** The demo banner is hidden in panel mode to preserve card space; the top bar identifies Demo, each card distinguishes Demo from Hardware, and Reset demo stays available with an accessible label. Add is omitted because hosted demo enrollment is unavailable. At widths below 360px, the top bar and stacked cards do not overflow horizontally.
- **UI-CONTROL-01 — Accessible and safe controls:** Icon-only actions have an accessible name and an identifiable action. Device labels and confirmation copy are rendered as text, not executable markup. Confirmation controls retain both cancel and confirm actions and respect the disabled state.
- **UI-API-DOC-01 — API reference rendering:** The API reference shows supported operations from `/openapi.json`, renders descriptions as text, and reports an invalid or unavailable document in its status region without rendering partial operation rows.
- **UI-PWA-01 — Offline app shell:** The manifest and root-scoped worker are served with the correct content types; the worker caches only versioned static shell assets and bypasses every `/api/*` request.
- **UI-STATUS-01 — Plain-language status with diagnostics:** Main cards use the plain-language availability labels; technical GATT, advertisement-age, travel-rate, failure, and transport details remain available inside the device page’s Advanced disclosure.
- **UI-POSITION-01 — Direct and preset positioning:** Position-capable blinds expose a keyboard-accessible graphic slider, a range fallback, and five labelled percent-open presets. Position commands commit on release and convert to the API's percent-closed contract. The panel view keeps its compact controls.
- **UI-NAV-01 — Mobile navigation:** Mobile tabs show a text label below each icon, mark the active route, and provide 44×44 CSS-pixel targets. Settings replaces service status in the tab bar. Panel mode hides the tab bar.
- **UI-MOBILE-01 — One-screen blind control:** At 360px and 390px phone widths, the Blinds screen shows one selected blind, a labelled blind picker, batch controls, and bottom navigation without document or app scrolling. Notifications do not cover the blind controls, and buttons remain reachable.
- **UI-MOBILE-02 — Short phones and rotation:** At 375×667, 320×568 and a constrained 375×500 viewport, the blind controls and Details stay touch-reachable via the content scroll region, without scrolling the whole document or losing bottom navigation. Touch-first phone landscape retains mobile navigation and the selected blind. 480×480 still uses the desk-panel layout in both WebKit and Chromium.
- **UI-REFRESH-01 — Stable refresh during interaction:** Periodic refresh pauses during a graphic or range drag, while a text input/select/textarea has focus, or while a confirmation is open. Quiet refreshes preserve card controls and focus.
- **UI-COMMAND-01 — Command completion unlocks controls:** With focus left on Stop, an acknowledged command re-enables Open and Close and allows a second command without Refresh or a focus change. A completed position command similarly re-enables its focused target control while last-reported telemetry remains unchanged. An outcome that may have reached hardware keeps Open, Close, and positioning locked until a newer position is reported; Stop remains available.
- **UI-POSITION-02 — Movement target feedback:** While current and target positions differ, cards show “Last reported” and “Target” side by side in percent open.
- **UI-MOBILE-03 — Phone action order:** The selected blind’s individual Open, Stop, and Close controls appear before whole-home actions. The direct-position hint is concise, and the top bar does not duplicate the Settings tab.
- **UI-DESKTOP-01 — Room overview:** Desktop shows all managed rooms in a compact overview with each blind’s individual controls visible before scrolling. Position sliders and presets expand on demand.
- **UI-BATCH-01 — Whole-home confirmation:** Both Open all and Close all require confirmation before a batch request is sent.
- **UI-DEMO-01 — Demo availability labels:** Demo mode hides the unavailable Add shortcut, labels compact controls as Demo or Hardware, and identifies self-hosted service settings as unavailable in the hosted demo.
- **UI-INPUT-01 — Inline enrollment validation:** Display names are required, limited to 64 characters, and report errors with `aria-invalid` and `aria-describedby` before the add request is sent.
- **UI-THEME-01 — Theme controls:** The header icon toggles directly between explicit Dark and Light themes and updates its glyph. Auto and High contrast remain selectable from Settings; Auto follows system color and contrast preferences.
- **UI-UNDO-01 — Undo positioning and bulk actions:** Position and completed all-blinds actions offer icon-only undo actions. A later command on an affected blind invalidates its bulk undo.
- **UI-PREF-01 — Display and theme selection:** The icon-only layout control cycles Auto, Mobile, Compact, and Desktop in that order and updates its glyph and accessible name. The theme icon toggles Dark and Light. Unsupported theme values do not apply.
- **UI-ROOM-01 — Room grouping:** Assigned blinds retain visible room labels and blinds without a room appear under Unassigned. Card names omit a matching room-name prefix and separator. All room cards use one responsive grid so room boundaries do not force a new row or leave unused columns.
- **UI-ROOM-02 — Room management:** Add-blind and blind-details flows offer Unassigned, existing room suggestions, and a custom room name. Room names are trimmed, limited to 40 characters, and reserve Unassigned. A room rename updates all members; removing a room moves them to Unassigned without changing enrollment IDs. Room controls remain keyboard accessible and provide 44 CSS-pixel targets on small screens.
- **UI-ROOM-03 — Create a room:** Room management creates a derived room by assigning a selected blind, uses labelled native controls, rejects duplicate names, and explains when no blind is available.

## API

- **API-STARTUP-01 — Startup mode selection:** With no configured startup source, legacy mode behavior remains. Every process start fetches the configured remote startup document (or reads the configured mounted file) before persistent state, authentication, adapters, or workers initialize; a successful document can keep the same revision indefinitely. A valid versioned document selects demo or standard mode; local `SOMARIS_DEMO_MODE=true` forces demo. A configured but unavailable, untrusted, malformed, oversized, redirected, non-Unicode URL, nonregular mounted file, or document with unknown fields fails startup. Mounted-file checks reject symlinks and return promptly for FIFOs. Runtime metadata includes only source type, revision, digest, and template status.
- **API-STARTUP-02 — Portable config isolation:** Portable import/export and scheduled sync keep their existing contracts and cannot set app mode, startup template, or deployment-local hardware policy.
- **API-HARDWARE-01 — Deployment hardware lock:** With hardware disabled, BLE scans, battery and motor-settings reads, integrated LAN observation and enrollment probes, and physical commands do not call drivers. Persistent standard-mode auth and state remain enabled, queued physical commands and orphaned command records are cancelled before replay, and simulator commands continue to work.
- **API-DEMO-TEMPLATE-01 — Declarative household cloning:** A validated startup template seeds the four stable simulator IDs and room assignments. Each visitor gets an isolated clone, and Reset demo restores that visitor's template state. Invalid optional templates use the bundled safe defaults without changing the selected app mode.
- **API-ROOM-01 — Persisted room assignment:** Enrollment accepts an optional room; the managed-device record exposes the persisted assignment. Updating or clearing a room keeps the enrollment ID and history association.
- **API-ROOM-02 — Derived room lifecycle:** Room listing contains the case-insensitive unique labels in use. Rename updates all members together; removal clears every member's assignment. Invalid, reserved, too-long, missing, and conflicting room names return documented errors.
- **API-BATCH-01 — Selected targets:** Batch requests may specify unique enrollment IDs. Omitted targets preserve the all-enrolled behavior; explicit selections are snapshotted and included in idempotency comparisons.
- **UI-SERVICE-01 — Settings and service summary:** The dashboard exposes a Settings icon action and Settings page. Service diagnostics remain available there, and the summary renders as text.
- **UI-RUNTIME-01 — Read-only runtime status:** System Health displays active app mode, effective physical-hardware capability, local hardware policy, startup source type, revision, digest, and demo-template status without exposing a URL or mounted path.

## Bluetooth cleanup

- **BLE-CLEANUP-01 — Bounded disconnect cleanup:** After a BLE operation, Somaris attempts disconnect cleanup and does not wait on a disconnect indefinitely. Cleanup finishes within the service's documented 10-second command-finalization allowance, including when the adapter returns an error or never completes.

## Demo session

- **DEMO-RESET-01 — Session reset:** Reset restores the seeded demo household and clears that visitor's command history and activity. An in-flight simulator command does not change the restored state after reset.

The dashboard contracts complement the user-facing behavior described in the README. BLE-CLEANUP-01 follows the command cleanup limit documented in the README's API section.
