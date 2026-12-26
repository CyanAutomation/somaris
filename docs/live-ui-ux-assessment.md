# Live UI and UX assessment

## Implementation status

The local changes address the findings below. Batch review now uses the service's eligibility calculation, Compact exposes navigation, and status, command history and diagnostic disclosures distinguish evidence from intent. Settings are grouped by purpose and ownership. Git sync uses the full portable configuration. See [dashboard and API action coverage](ui-api-parity.md) for routes and client responsibilities.

The implementation has been exercised with local simulators and browser test doubles. The deployed LAN instance and physical movement have not been revalidated with these changes. Real screen readers, phones and wall panels still need hands-on verification.

Assessment of the LAN dashboard against `origin/main` at `de4d7c2` (26 December 2026). The live deployment may differ from the checkout. Findings below distinguish observed behavior from source-based explanations. Household names are omitted.

## Must address

| Priority | Finding and evidence | Recommended change |
| --- | --- | --- |
| High | Room and all-blind confirmations rejected the displayed selection with “Blind readiness changed after confirmation.” Retrying the room confirmation produced the same result. The dialogs listed ready and skipped blinds, but no batch started. | Use one eligibility calculation for preview and submission. In the checkout, the UI excludes blinds already at the requested endpoint while the server's readiness comparison does not. Return a server preview or align both rules; retain the membership check and require review only for real changes. |
| High | A blind displayed Online, yet Close and Stop both failed to connect. The service still reported a BlueZ adapter available. | Separate recent advertisement, last successful connection and command reachability in the card. Explain the failed Stop clearly and offer a path to local control. Do not imply an adapter check proves the motor is reachable. |
| High | After a position command, a notification said the target was reached while Activity still described the write as sent and movement unconfirmed. The card labels the position as last reported. | Use the same evidence and freshness rules for command completion, card position and activity. Distinguish acknowledgement, observed target and physical movement; show the observation time. Investigate the notification before treating it as proof of movement. |
| High | Compact display showed icon controls but no visible Settings, Rooms or Activity navigation. The browser Back action was needed to reach settings and restore Automatic. | Provide a persistent, accessible route to settings and navigation in Compact. Give icon controls visible labels or a clear legend, while retaining accessible names. |
| Medium | After a rejected group command, the confirmation stayed open and repeated the same error. Multiple notifications and inline messages repeated the error, and the text contained a doubled period. | Keep one actionable error within the confirmation. Show what changed and allow cancel or a refreshed review; clear obsolete messages after dismissal or a successful action. |
| Medium | A “Blind added” panel remained on the dashboard after the temporary simulator was removed, still offering its details. It occupied substantial space in Mobile mode until dismissed. | Clear or update enrollment confirmation when its device is removed. Keep the panel compact and make its actions reflect the current device state. |
| Medium | Git sync exposed ten separate scope checkboxes, even when all were selected, and required a scope before preview. | Remove the selector and preview the complete portable configuration. The accompanying change implements this; previously approved partial policies pause for review. |
| Medium | The Health page reported “Publishing configuration unconfirmed” while the dashboard was reachable from this browser. The explanation is accurate but the general “Review needed” label makes the problem hard to interpret. | Distinguish missing deployment metadata from a failed reachability check. Show a specific next step and keep host checks separate from client connectivity and motor control. |
| Medium | In the position editor the visible percentage means open, while the service uses percent closed. The initial accessibility tree exposed presets as checkboxes even though clicking one immediately sent a command. | Use buttons with explicit action names for presets and explain that choosing one moves the blind. Preserve the open/closed labels and ensure screen reader semantics match the action. |

## Opportunities for improvement

- Give unavailable blinds a short reason and a direct refresh action, with the longer explanation in details. The full card repeated the same warning.
- Put room and all-blind actions close to the relevant controls and show the number of affected blinds in the confirmation. Fix “a open” in confirmation copy.
- Show a compact command timeline per blind: queued, connecting, write acknowledged, observed position or failure. Include the last observation time and avoid claiming physical movement from a write response.
- Make diagnostic identifiers and SHA-256 values expandable or copyable. The sync preview currently gives hashes prominence ahead of user-facing changes.
- Group service settings by ownership and purpose; explain why deployment settings are locked and show the deployment action required to change them.
- Use the same navigation model across desktop, mobile and compact modes. Review focus return after inline confirmations and navigation, especially with a keyboard or screen reader.
- Check touch target size, text scaling, safe areas and contrast at narrow widths and with long room names. The forced Mobile and Compact layouts were inspected at the existing browser viewport; this is not a substitute for testing real phones or wall panels.

## Coverage and limits

- Exercised individual Close, Stop and a percentage preset on physical devices. One connection failed; the other writes were acknowledged. The app later reported the second blind closed. No person or camera verified physical movement.
- Exercised room and all-blind confirmation, cancellation and the repeated rejection. No successful physical group batch was established.
- Added a temporary simulator, issued Open, Stop, position and Close, assigned it to a temporary room, renamed the room and saved its appearance. Restored its scenario to Normal and removed the temporary enrollment and room. Activity records remain as normal.
- Checked discovery, the Shelly setup form, unavailable-device feedback, device details, room management, activity filters, settings sections, health refresh, theme and display preferences. Restored automatic theme and display mode.
- Exported the current configuration and previewed the file and the existing public URL. Both previews reported no changes; Apply was disabled. Previewed the saved Git sync source without changing its policy.
- Inspected maintenance confirmations and cancelled them. Did not restart the service, reset settings, change the administrator passphrase, run endpoint calibration or modify a real Shelly controller. These require a separate controlled environment or supervised operation. Advanced motor speed was inspected without changing a physical setting.
- Browser accessibility tree and screenshots were reviewed. Screen reader testing, real device viewport testing, offline recovery and an actual changed configuration import remain unverified.
