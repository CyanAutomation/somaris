# Room icon vocabulary

Room icons are stored as stable string IDs in `presentation.icon`. The API and portable schema validate the IDs; the dashboard maps them to reusable 24 px outline SVGs using the current text color. Keep the glyphs legible at the room heading size and give them consistent stroke weight and viewBox geometry.

| ID | Label | Intended use |
| --- | --- | --- |
| `home` | Home | Whole home or general space |
| `rooms` | Rooms | Generic room without a more specific match |
| `activity` | Activity | Shared or flexible activity space |
| `service` | Service | Utility or service area |
| `display` | Display | Media or display room |
| `bedroom` | Bedroom | Bedroom or sleeping space |
| `living_room` | Living room | Lounge or family room |
| `kitchen` | Kitchen | Kitchen or food preparation area |
| `bathroom` | Bathroom | Bathroom or washroom |
| `office` | Office | Study or work room |
| `entryway` | Entryway | Hall, foyer, or entrance |

`home`, `rooms`, `activity`, `service`, and `display` are the frozen schema v2 vocabulary. Schema v3 adds the six room-specific IDs. V2 export remains available when every configured icon fits that original list; it returns HTTP 409 if a newer icon is in use. V1 export omits presentation metadata.

The reusable picker in `ui/components.mts` owns the ID-to-label list and renders accessible native radio controls. Keep it synchronized with `RoomIcon` in `src/rooms.rs`, `RoomIconName` in `ui/types.d.mts`, the OpenAPI enum, and the schema example when adding an icon. Add focused tests for rendering, parsing, API persistence, and old-schema compatibility.
