# D&D Campaign Hub 0.15.0-beta.5

**Beta / unstable release from `dev`.** Adds native campaign creation through the agent authoring API and includes all beta.4 features and fixes. Manual Obsidian acceptance testing remains pending.

## New since beta.4

- Create a complete campaign with `create_campaign`, without opening an Obsidian dialog. The operation initializes native folders, `World.md`, GM house rules and a default party.
- Discover its exact input schema with `describe`. Only `name` is required; the game system defaults to `dnd-5e`, the role to `GM`, and the world name to the campaign name. Existing Calendarium calendars and a start date are optional.
- Run campaign creation as a standalone batch. Omit `campaignPath` to infer `ttrpgs/<name>`, then use the returned path in subsequent content batches. Other operations still require an existing indexed campaign.
- Use the same creation service through the campaign dialog, file requests, CLI, in-process API and local MCP bridge.
- Preview without creating campaign contents or party settings. Completed request IDs replay their recorded paths and IDs, including after plugin reload.
- Reject unsafe names, path traversal, occupied paths and case conflicts. Failed creation removes only owned unchanged notes, empty folders and party records; concurrent edits are preserved and incomplete recovery is reported.
- Update the original generated `.dnd-hub/agent/README.md` while preserving customized guides and concurrent edits.

## Install or update

Download `main.js`, `manifest.json` and `styles.css` into your test vault's `.obsidian/plugins/dnd-campaign-hub/` directory, then reload Obsidian. The attached `dnd-campaign-hub-0.15.0-beta.5.zip` contains those same three files at its root. Minimum Obsidian version: 1.5.0.

BRAT users can select `v0.15.0-beta.5` explicitly for `dmvalar/dnd-campaign-hub`.

MCP/CLI users should update their repository checkout to this tag and run `npm ci` with Node.js 18 or newer. The bridge is separate from the installed plugin files.

## Try campaign creation

Enable **D&D Campaign Hub settings → Setup → Agent content requests**, or run **Process agent content requests** manually. Keep the target vault open.

Follow the [authoring guide](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.5/docs/agent-authoring.md) and these runnable JSON examples:

- [Fetch the campaign schema](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.5/examples/agent-authoring/campaign-describe.json).
- [Preview a campaign](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.5/examples/agent-authoring/campaign-preview.json).
- [Create the campaign](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.5/examples/agent-authoring/campaign-create.json) using a fresh request ID after reviewing the preview.

The result includes `campaignPath`, `worldPath`, `notePath` and `partyId`. The campaign is discoverable through `list_campaigns` and can be used by subsequent authoring operations.

## Validation and remaining acceptance checks

- TypeScript check, all **444 tests across 37 files**, and production build passed.
- Includes **25 additional tests** since beta.4, covering native initialization, dry-run state preservation, input/path validation, collisions, replay after reload, partial-write recovery, concurrent edits and actual stdio MCP campaign creation.
- Manually confirm the campaign dialog and agent-created GM/player campaigns work in Obsidian, including normal hub navigation, party selection and optional calendar integration, before a stable release.

Report issues at [GitHub Issues](https://github.com/dmvalar/dnd-campaign-hub/issues) with version `0.15.0-beta.5`, reproduction steps and relevant console errors. For authoring failures, include the request ID and status without private campaign content.

See the [changelog](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.5/CHANGELOG.md) and [changes since beta.4](https://github.com/dmvalar/dnd-campaign-hub/compare/v0.15.0-beta.4...v0.15.0-beta.5).
