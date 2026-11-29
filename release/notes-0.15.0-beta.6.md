# D&D Campaign Hub 0.15.0-beta.6

**Beta / unstable release from `dev`.** Improves encounter reinforcements, battlemap initiative integration and token note navigation. Includes all beta.5 features, including native campaign creation through the agent API. Manual Obsidian acceptance testing remains pending.

## New since beta.5

- Right-click a token to see its instance name at the top of the menu. **Open Note in New Window** opens its linked monster, NPC or player note in a separate desktop Obsidian window; mobile opens a new tab. Missing or ambiguous note links disable the action.
- Placing or duplicating a creature, NPC or player token on a battle map offers to add it to the active initiative tracker. Acceptance links the exact token and applies its assigned border color. Existing PCs attach to their current tracker row instead of appearing twice.
- The first accepted token can link an unlinked map to the active encounter. A map linked to another encounter does not silently add participants to the wrong combat. Use **Link Encounter → Active** to explicitly move an active combat to another map, and **Unlink Encounter** to release its binding.
- Reinforcements check colors already present in the tracker and the whole incoming batch. With Goblin (Red) and Goblin (Green) present, the next Goblin becomes Goblin (Blue). Existing names remain unchanged; the tracker’s Add Creature dialog offers color naming alongside numbered mode.
- Colors remain unique beyond the named palette. Imported numbered creatures reserve their assigned map border colors, and legacy colors remain reserved after renaming.
- Tracker-to-map placement and bulk import preserve exact combatant/token links after initiative reordering and reuse prepared tokens without confusing same-name notes.
- Projected token borders redraw on color-only changes. Auto-pan and combat vision resolve the correct instance, including members of collapsed token groups.
- Stale confirmations, imports and encounter launches are ignored after the map or active combat changes. Map loading, history restoration and tracker imports do not prompt to add participants.

## Install or update

Download `main.js`, `manifest.json` and `styles.css` into your test vault's `.obsidian/plugins/dnd-campaign-hub/` directory, then reload Obsidian. The attached `dnd-campaign-hub-0.15.0-beta.6.zip` contains the same three files at its root. Minimum Obsidian version: 1.5.0.

BRAT users can select `v0.15.0-beta.6` explicitly for `dmvalar/dnd-campaign-hub`.

See the [encounter and map workflow](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.6/docs/encounter-builder.md). Agent-authoring users can continue using the [API guide](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.6/docs/agent-authoring.md).

## Validation and acceptance

- TypeScript check, all **526 tests across 42 files**, and production build passed.
- **82 additional tests** since beta.5 cover incremental colors, palette exhaustion, undo/resume, imported numeric colors, exact token identity, reordered imports, note resolution, desktop/mobile menu actions and stale asynchronous work.
- Before stable release, manually check the right-click menu and desktop popout, placement confirmation and cancellation, map rebind/unlink, and projected borders/vision in Obsidian. Automated tests do not replace these display checks.

Use **Save Combat** and **Resume Combat** to preserve current colors and token links. Map-origin additions affect the tracker; the original encounter note is not automatically rewritten by token placement.

Report issues at [GitHub Issues](https://github.com/dmvalar/dnd-campaign-hub/issues) with version `0.15.0-beta.6`, reproduction steps and relevant console errors.

See the [changelog](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.6/CHANGELOG.md) and [changes since beta.5](https://github.com/dmvalar/dnd-campaign-hub/compare/v0.15.0-beta.5...v0.15.0-beta.6).
