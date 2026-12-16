export const VAULT_AGENT_GUIDE = `# D&D Campaign Hub: content-agent instructions

Use the plugin's authoring API to create compatible content. Do not write marker,
map-annotation, party or third-party plugin JSON yourself.

Obsidian must be open, D&D Campaign Hub loaded, and Agent content requests enabled
in the plugin settings. Alternatively the DM can run Process agent content requests.

Write complete UTF-8 JSON requests to:
.dnd-hub/agent/requests/<requestId>.json

Read acknowledgements from:
.dnd-hub/agent/results/<requestId>.json

Use a new requestId containing letters/digits/hyphens/underscores for each new
request. The JSON requestId must match its filename. Write a temporary file first,
then publish the complete JSON file. Do not modify a published request.

Discover the existing campaigns:
{"schemaVersion":1,"requestId":"find-campaigns-001","action":"list_campaigns"}

Find existing token/map images:
{"schemaVersion":1,"requestId":"find-images-001","action":"list_assets","query":"goblin"}

Get exactly one operation's input schema before creating content:
{"schemaVersion":1,"requestId":"monster-schema-001","action":"describe","operation":"create_monster"}

Supported operations: create_campaign, create_monster, create_npc, create_adventure,
create_scene, create_encounter, create_map, create_session. Monsters require a
complete structured statblock and token.imagePath pointing to an existing vault
image. NPCs optionally accept that same statblock schema and an image token. Artwork
generation or copying images into the vault is a separate step. URLs and arbitrary
local paths are rejected.

Create a campaign in its own batch. Its only required input is name. The plugin
uses ttrpgs/<trimmed name> as the campaign folder. Omit campaignPath or supply that
exact path. The world defaults to the name, system to dnd-5e and role to GM.
See the schema for supported system IDs, role options, dmName and calendar fields.

Get the campaign creation schema:
{"schemaVersion":1,"requestId":"campaign-schema-001","action":"describe","operation":"create_campaign"}

Preview campaign creation:
{"schemaVersion":1,"requestId":"campaign-preview-001","dryRun":true,"operations":[{"id":"campaign","type":"create_campaign","input":{"name":"Lantern Coast"}}]}

Create the campaign after reviewing the preview:
{"schemaVersion":1,"requestId":"campaign-create-001","dryRun":false,"operations":[{"id":"campaign","type":"create_campaign","input":{"name":"Lantern Coast"}}]}

A completed creation returns campaignPath, worldPath, notePath and partyId in
results.campaign. Use the returned campaignPath in a separate batch for follow-up content.
All other creation batches require an existing, indexed campaign folder.

Batch format for existing campaigns:
{"schemaVersion":1,"requestId":"my-batch-preview-001","campaignPath":"ttrpgs/My Campaign","dryRun":true,"operations":[{"id":"adventure","type":"create_adventure","input":{"name":"The Haunted Keep","problem":"A missing patrol"}},{"id":"scene","type":"create_scene","input":{"name":"The Gate","adventurePath":{"$ref":"adventure.notePath"},"sceneNumber":1}}]}

Use explicit full vault-relative .md paths, not wikilink strings, for relationships.
Use {"$ref":"previousOperationId.notePath"} for notes created earlier in the same
batch. References cannot point forward. Other returned IDs such as mapId/tokenId
are available through the same syntax. Preview IDs are provisional.

Preview to validate, then submit the intended batch with dryRun false and a fresh
requestId under the user's original authorization. Only content is simulated:
file/MCP transports still create request/result records. A batch is limited to 100
operations and 2 MiB. Existing notes are never replaced by create requests. Scope
relationships to the explicit campaign and adventure. Duplicate scene/session
numbers are rejected, never silently renumbered.

Manage a scene's Quick Add Token reserves with these batch operations:
list_quick_add_token_widgets, create_quick_add_token_widget, add_quick_add_tokens,
remove_quick_add_tokens, reorder_quick_add_tokens. Fetch the relevant schemas with
describe. Start with the exact scenePath from search. The first widget assigns a
stable sceneId. Later requests can use sceneId even after a note rename. Results
include the widget IDs and each reserve's saved marker order. To add a marker,
use its ID from a character note or supply its exact, unique library name.

Manage dim-light zones on a saved battlemap with list_dim_light_zones,
create_dim_light_zone, edit_dim_light_zone and remove_dim_light_zone. Use
the map or scene note's full mapPath and supply mapId if the note links several
maps. Zone edits and removal use the stable zoneId returned by creation or
listing. Use active to toggle a zone and points to replace its polygon. Points
are ordered image coordinates in pixels from the top-left, and the polygon
closes automatically. Results include the resulting zones.

Use list_token_lights and set_token_light for lights on existing token instances.
Supply mapPath and, when several maps are linked, mapId. List tokens to get each
instanceId, then use that ID to set bright (radius in feet), dim (extra range in
feet) or active. Zero is valid. Disabling a light keeps its values. Token lights
on the DM layer are hidden in the player view.

On completed, use results.<operationId>.notePath, tokenId and mapId. Inspect warnings.
Reusing the identical committed requestId replays its stored outcome without
duplicating content. Corrected requests need a fresh requestId.

On failed, inspect error and recoveryErrors. The plugin attempts conditional rollback,
preserving concurrent DM changes. On interrupted or nonempty recoveryErrors, inspect
files and plannedResults before creating replacement content. Never assume a timeout
means the request was canceled. New notes have dnd_hub_authoring metadata identifying
their request and operation. Crash recovery deliberately blocks automatic replay.

MCP/CLI bridge, source setup and full examples:
https://github.com/dmvalar/dnd-campaign-hub/blob/dev/docs/agent-authoring.md
`;
