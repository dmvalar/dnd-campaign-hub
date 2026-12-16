# Agent content authoring

The authoring API is available from v0.15.0-beta.4. Campaign creation is available from v0.15.0-beta.5; its `describe` response lists `create_campaign`.

Agents can create plugin-native campaigns, monsters, NPCs, adventures, scenes, encounters, maps, and sessions without opening creation forms. All transports call the same versioned API inside Obsidian. No AI subscription or model is built into the plugin; use your existing agents.

## Setup

1. Install v0.15.0-beta.4 or a newer build and reload Obsidian.
2. In **D&D Campaign Hub → Setup**, enable **Agent content requests**. Keep the target vault open.
3. Choose file requests, the CLI, or the local MCP bridge below.

The plugin creates `.dnd-hub/agent/README.md` with instructions you can give to content agents. This is separate from the repository's developer `AGENTS.md`. The original, unedited generated guide is upgraded to include campaign creation; customized copies and concurrent edits are preserved.

The command **D&D Campaign Hub: Process agent content requests** processes queued requests on demand without enabling automatic polling. Automatic polling checks every five seconds. It does not open notes or interrupt the DM with creation forms.

## Connection options

### Any agent with vault file access

Write a complete UTF-8 request to `.dnd-hub/agent/requests/<requestId>.json`; read the reply from `.dnd-hub/agent/results/<requestId>.json`. Publish complete files using a temporary file and rename, and never modify a published request. The request ID must match the filename, use letters/digits/hyphens/underscores, start with a letter or digit, and be at most 100 characters.

Start by asking the agent to read `.dnd-hub/agent/README.md`. It can request schemas and discover paths through the same file interface.

### CLI

Clone this repository and run `npm ci` with Node.js 18 or newer. From its root:

```powershell
node tools/dnd-hub-agent.mjs --vault "C:/path/to/TTRPG Vault" --request "examples/agent-authoring/adventure-batch.json"
```

Edit the example's campaign and image paths before sending it. The example is a preview. For creation, choose a fresh request ID and set `dryRun` to `false`.

### MCP

After `npm ci`, add a **local stdio MCP server** in your agent client's configuration. Use its configuration format with this command and arguments:

```json
{
  "command": "node",
  "args": [
    "C:/path/to/dnd-campaign-hub/tools/dnd-hub-agent.mjs",
    "--vault",
    "C:/path/to/TTRPG Vault"
  ]
}
```

Use absolute paths. This bridge uses the official MCP SDK and exchanges requests through the vault; it does not open a network port. The local filesystem must support hard links for the bridge's exclusive request-file publishing. Direct file requests remain available independently.

Six MCP tools keep automatic tool discovery small:

| Tool | Purpose |
| --- | --- |
| `dnd_hub_describe` | List capabilities, or fetch one operation's exact input schema with `operation`. |
| `dnd_hub_list_campaigns` | Find existing campaign folders. |
| `dnd_hub_search` | Find existing content by name/path and optional entity type. |
| `dnd_hub_read_note` | Read a campaign or shared bestiary note. |
| `dnd_hub_list_assets` | Find existing vault image paths. |
| `dnd_hub_create_batch` | Preview or create linked content and manage scene token reserves. |

Fetch only the schemas needed for the task. The bridge generates request IDs when omitted, but supplying an explicit ID makes interrupted calls easier to identify. A timeout stops waiting; it does not cancel the queued request.

## Authoring operations

The source of the machine-readable input schemas is [schemas.json](../src/automation/schemas.json). Runtime validation also checks relationships, collisions, images, party membership and statblock values.

| Operation | Required input | Result and behavior |
| --- | --- | --- |
| `create_campaign` | `name` | Creates the campaign folder and notes and registers its default party. Returns `campaignPath`, `partyId`, and the path to `World.md` as both `worldPath` and `notePath`. |
| `create_monster` | `name`, `statblock`, `token.imagePath` | Creates `z_Beastiarity/<name>.md`, complete statblock data, a readable Markdown summary, an inline statblock, and a reusable image-backed creature token. Returns `notePath`, `tokenId`. |
| `create_npc` | `name` | Uses the NPC template and registers a token. Story fields, image appearance and the same full `statblock` schema are optional. Returns `notePath`, `tokenId`. |
| `create_adventure` | `name` | Creates the canonical adventure folder note. Accepts problem, level range, expected sessions and descriptive Markdown. |
| `create_scene` | `name`, `adventurePath`, `sceneNumber` | Uses canonical adventure membership and scene layout. Accepts goal, description, act/type/duration/difficulty, `npcPaths` and `mapPaths`. Maps render as native `dnd-map` blocks. |
| `create_encounter` | `name`, `creatures` | Uses linked monster/NPC statblocks and the plugin's difficulty calculation. Supports count, fixed initiative including zero, current/temp HP, friendly/hidden state, selected party, and an optional scene link. Registers the stored encounter. |
| `create_map` | `name`, `imagePath` | Creates a native annotation record and map note. Accepts grid, scale and paired image width/height. Starts with blank annotations. Returns `notePath`, `mapId`. |
| `create_session` | No fields required inside `input` | Creates the next planned session in the explicit campaign. Supports date/title/number, linked adventures, planned scenes, starting scene, party, location and prep text; updates relevant backlinks. |
| `list_quick_add_token_widgets` | One scene selector | Returns the scene ID when assigned and every widget with its ordered markers. |
| `create_quick_add_token_widget` | One scene selector | Appends an empty reserve to the scene. Assigns a scene ID on first use and returns the new widget ID. |
| `add_quick_add_tokens` | One scene selector, `widgetId`, and either `markerIds` or `markerNames` | Appends existing library markers once each. Names must match one library entry exactly, ignoring case. |
| `remove_quick_add_tokens` | One scene selector, `widgetId`, `markerIds` | Removes entries from the reserve while preserving marker definitions and their map instances. |
| `reorder_quick_add_tokens` | One scene selector, `widgetId`, `markerIds` | Sets the full reserve order. Include each current entry exactly once. |

Run `create_campaign` as the sole operation in its batch. The plugin derives the folder as `ttrpgs/<trimmed name>`. Omit `campaignPath` or supply that exact path. All other creation batches require an existing, indexed campaign folder in `campaignPath` with a `World.md`. The bestiary is shared, matching the existing plugin convention, including the historical folder spelling `z_Beastiarity`.

Monster statblocks require size, creature type, AC, HP, speed, six ability scores in STR/DEX/CON/INT/WIS/CHA order, and CR. They also support saves, skills, hit dice, senses, languages, vulnerabilities/resistances/immunities, traits, actions, bonus actions, reactions and legendary actions. Omit optional fields instead of supplying empty strings. Text is safely serialized as YAML, including quotes and multiline descriptions.

Token images must already exist as indexed raster files in the vault. Agents can generate/download artwork separately and put it into the vault first, then discover it using `list_assets`. The creation API does not generate images, download URLs or read arbitrary external files. Token sizing, image fit, colors and senses use the normal marker library. Fantasy Statblocks is optional: its supported registration is used when available, while existing same-name entries are preserved with a warning. The note also embeds its full statblock.

Maps accept existing raster images. Supply both `width` and `height` when automatic media dimensions are unavailable. This version creates blank maps; automatic wall drawing, fog editing and token placement are not exposed by the batch API.

## Manage a scene token reserve

In Obsidian, run **Insert Quick Add Token widget** in a scene or use the scene's **Quick Add Token** action. **Edit reserve** opens the searchable library and shows suggestions from linked characters and encounters. Choose the target map and layer, then select a reserve token and click the map once. The default layer is **GM**. Escape cancels placement. The counts beside each reserve entry show existing instances on the selected map.

From the API, use an exact `scenePath`, a `sceneId` returned by an earlier call, or an unambiguous `sceneName`. Use a new request ID to read the current reserve, since reusing a completed batch ID returns its original receipt. Each mutation returns the widget state at that step in the batch. [Create and populate a reserve](../examples/agent-authoring/quick-add-token-batch.json)

## Manage dim-light zones on a battlemap

In the GM map, open **Background → Lights → Dim-light zone**. Click the vertices and close the polygon by clicking the first point or pressing Enter. Drag a vertex to reshape the zone. Right-click the zone to rename it, toggle it or delete it. Enable the map's regular fog and darkness for a dark environment outside the zones.

Use `list_dim_light_zones`, `create_dim_light_zone`, `edit_dim_light_zone` and `remove_dim_light_zone` on a saved map. Supply the exact map or scene note's `mapPath` within the campaign, plus `mapId` if the note links several maps. The `points` array has 3–128 ordered vertices in image pixels from the top-left. The polygon closes automatically. Use the returned `zoneId` to edit or remove a zone. An edit can change `name`, `points` and `active`. Results include the zone state at that step of the batch. [Create and toggle a zone](../examples/agent-authoring/dim-light-zone-batch.json)

## Manage lights on placed tokens

Use `list_token_lights` with the map or scene note's `mapPath`. Add `mapId` if that note links more than one saved map. Results identify each token by its `instanceId`. Use `set_token_light` on that ID to change one or both radii or the on/off state. `bright` is the bright radius in feet and `dim` adds to that radius. Both accept zero. Setting `active` to false keeps the radii for the next activation. The same settings are available under **Light → Custom** in the GM token menu. Lights on the GM layer stay hidden from players. [Set custom token light](../examples/agent-authoring/token-light-batch.json)

## Create a campaign

1. Fetch the operation's schema. Over MCP, call `dnd_hub_describe` with `{"operation":"create_campaign"}`. [Describe request](../examples/agent-authoring/campaign-describe.json)
2. Edit the name and optional settings, submit the preview, and inspect its planned files and warnings. [Preview request](../examples/agent-authoring/campaign-preview.json)
3. Submit the same operation input with `dryRun` set to `false` and a fresh request ID. Use the completed result's `results.campaign.campaignPath` for subsequent content batches. [Creation request](../examples/agent-authoring/campaign-create.json)

The `world` defaults to the campaign name, `system` defaults to `dnd-5e`, and `role` defaults to `GM`. Use `GM` or `player` for the role. The schema lists the canonical system IDs. Use `dmName` to record the GM's name. To attach an existing Calendarium calendar, pass its `calendarId`. The start date defaults to year 1, month 1, day 1. Override those defaults with integer `year`, `month` and `day` values in `startDate`.

To run an example through the CLI, pass its file path to `--request`. For `dnd_hub_create_batch` over MCP, pass `requestId`, `dryRun` and `operations` from either batch example. The bridge supplies `schemaVersion` and `action`.

## Batch references and preview

```json
{
  "schemaVersion": 1,
  "requestId": "keep-preview-001",
  "campaignPath": "ttrpgs/My Campaign",
  "dryRun": true,
  "operations": [
    {
      "id": "adventure",
      "type": "create_adventure",
      "input": { "name": "The Keep", "problem": "A missing patrol" }
    },
    {
      "id": "scene",
      "type": "create_scene",
      "input": {
        "name": "The Gate",
        "adventurePath": { "$ref": "adventure.notePath" },
        "sceneNumber": 1
      }
    }
  ]
}
```

References identify a preceding operation's result field. Full relationship paths include `.md` and are passed without wikilink wrappers; the plugin generates its own links. Put dependencies first: monster/NPC and adventure/map, then scene, encounter and session. Preview IDs are provisional; use references instead of copying IDs out of a preview.

`dryRun` validates the whole batch without creating content, registering parties or tokens, changing backlinks, or saving maps/encounters. File/MCP transports still write request/result records. After validation, submit the intended creation batch using `dryRun: false` and a fresh request ID under the user's existing authorization.

Requests support at most 100 operations and 2 MiB. Unknown fields, invalid paths, missing images, invalid statblocks, cross-campaign relationships, duplicate scene/session numbers and occupied note destinations are rejected. No active-campaign fallback is used. An encounter's party is included only when explicitly requested; disabled and absent PCs remain excluded.

## Results, retries and failures

- `preview`: inspect `results`, planned `files`, and `warnings`.
- `completed`: `results.<operationId>` contains actual paths/IDs.
- `failed`: inspect `error`. The plugin attempts rollback of its new notes and folders, parties, tokens, annotations, stored encounters and relationship edits.
- `interrupted`: completion could not be confirmed after a crash or receipt failure. Inspect `files` and `plannedResults` before creating replacement content.

Creation batches share one mutation queue. Entire batches are validated before content is written. Existing relationship updates compare the latest note bytes before writing; concurrent edits are preserved. Authored YAML comments, BOM/line endings and body content survive backlink/encounter-link updates. Rollback removes only unchanged content owned by the request. Nonempty `recoveryErrors` identifies content that needs inspection rather than silently overwriting DM changes.

Completed request IDs replay their stored outcomes, including after reload. Reusing an ID with different content is rejected. Corrected requests use a new ID. Crash-interrupted requests are deliberately not replayed automatically: file and third-party plugin storage cannot form one crash-atomic transaction. New notes carry `dnd_hub_authoring` metadata for recovery.

Keep receipts in `.dnd-hub/agent/receipts` while relying on replay protection. Removing a receipt removes its retry history. Old completed request/result files may be archived together once agents no longer need their acknowledgements. Existing note edits are limited to supported relationship updates and scene token reserves.

## In-process API

Other code running inside Obsidian can access the loaded plugin's `agentContentApi`:

```javascript
const hub = app.plugins.getPlugin("dnd-campaign-hub");
const result = await hub.agentContentApi.execute(request);
```

This uses the same schemas, queue, preview, receipts and services as file/MCP creation. It does not automate modal elements. `describe`, `listCampaigns`, `search` and `read` are available for discovery. The instruction guides and templates remain the compatibility source; API schema version 1 is separate from the plugin release version.

## Verification

```powershell
npm run check
npm run test -- tests/automation
npm run test
npm run build
```

Automated tests cover a full linked batch, launch in the real tracker, image-token registration, native map persistence, preview/no-write behavior, reload-safe replay, actual stdio MCP negotiation/calls, malformed requests, failed/partial writes, external/concurrent edits and conditional recovery. Visual statblock/token/map rendering and real-vault use still need Obsidian acceptance testing before release.
