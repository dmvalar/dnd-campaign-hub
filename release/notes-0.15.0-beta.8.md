# D&D Campaign Hub 0.15.0-beta.8

This prerelease adds scene token reserves and gives the GM direct control over the player camera. It also updates token movement, battlemap lighting and the player initiative tracker.

## Scene token reserves

Add a **Quick Add Token** widget to a GM scene note. Build an ordered reserve from the marker library, with suggestions from linked characters and encounters. Choose a token and click the target map to place an instance. Placement defaults to the DM layer. Removing a token from the reserve preserves its library definition and placed instances. The agent API can manage the same widgets.

## Player camera and movement

- Drag the player frame from the GM map to pan the selected display. **Follow** uses auto-pan at the selected zoom. In Free mode, use the player zoom controls and the whole-map view. In calibrated Battle mode, pan at the fixed physical scale.
- A token's drag ruler now follows the legal route around walls and doors. Retrace the path to shorten it or press Escape to cancel the move.
- Large, Huge and Gargantuan tokens can squeeze through gaps half their normal width, including doorways whose centres sit between their usual snap lines.

## Battlemap lighting

- Draw a polygon with **Background → Lights → Dim-light zone**. The zone ends at its boundary and uses the map's wall, door and fog visibility rules. Existing bright sources still illuminate the zone. Editing handles stay on the GM map.
- Choose **Custom** in a token's Light menu to set bright light and additional dim light independently. Turning the light off keeps both values. DM-layer tokens emit no light in the player view.
- Edit dim-light zones and token lights through the same agent API and map data used by the UI. Light markers stay clickable in Lights mode when a token overlaps them.

## Initiative visibility

The player tracker and battlemap overlay follow each linked token's layer. A manually hidden combatant stays hidden until the GM uses **Show to Players**. The GM tracker labels manual and map-based hiding separately, and same-name combatants follow their own token instances.

## Install and validate

Download `main.js`, `manifest.json` and `styles.css` into the vault's `.obsidian/plugins/dnd-campaign-hub/` directory, then reload Obsidian. The attached `dnd-campaign-hub-0.15.0-beta.8.zip` contains those three files at its root. The minimum Obsidian version is 1.5.0. BRAT users can select `v0.15.0-beta.8` for `dmvalar/dnd-campaign-hub`.

TypeScript checking, all **600 tests across 52 files**, and the production build passed. The features in this release were tested in the Obsidian test vault during development.

See the [changelog](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.8/CHANGELOG.md) and [changes since beta.7](https://github.com/dmvalar/dnd-campaign-hub/compare/v0.15.0-beta.7...v0.15.0-beta.8).
