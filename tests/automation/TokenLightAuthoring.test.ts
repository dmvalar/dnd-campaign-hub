import { describe, expect, it } from "vitest";
import { saveMapAnnotations } from "../../src/map/MapPersistence";
import { changeTokenLight, projectedTokenLight, tokenLightRange } from "../../src/map/tokenLight";
import { authoringFixture } from "./fixture";

describe("token light authoring", () => {
  it("edits one placed instance, preserves pending map changes and returns saved values across a toggle", async () => {
    const f = await authoringFixture();
    const mapId = "emerald";
    const mapPath = `${f.campaignPath}/Grotto.md`;
    const path = `.custom-obsidian/plugins/dnd-campaign-hub/map-annotations/${mapId}.json`;
    f.addNote(mapPath, `---\nmap_id: ${mapId}\n---\n# Grotto\n`);
    const map = {
      mapId, imageFile: "Assets/goblin.png", walls: [{ id: "door", open: false }],
      markers: [
        { id: "shark_first", markerId: "shark", position: { x: 10, y: 20 }, darkvision: 60 },
        { id: "shark_second", markerId: "shark", position: { x: 30, y: 40 }, light: { type: "torch", bright: 20, dim: 20 } },
      ],
    };
    f.storage.set(path, JSON.stringify(map));
    const configure = { id: "configure", type: "set_token_light", input: { mapPath, instanceId: "shark_first", bright: 0, dim: 10 } };
    const disable = { id: "disable", type: "set_token_light", input: { mapPath, instanceId: "shark_first", active: false } };
    const list = { id: "list", type: "list_token_lights", input: { mapPath } };
    const execute = (requestId: string, operations: unknown[], dryRun = false) =>
      f.api.execute({ schemaVersion: 1, requestId, campaignPath: f.campaignPath, operations, dryRun });
    const preview = await execute("preview", [configure, disable, list], true);
    expect(preview.status, preview.error).toBe("preview");
    expect(JSON.parse(f.storage.get(path)!)).toEqual(map);

    const walls = [{ id: "door", open: true }];
    saveMapAnnotations(f.plugin, { ...map, walls }, { querySelector: () => null } as unknown as HTMLElement);
    const result = await execute("configure", [configure, disable, list]);
    expect(result.status, result.error).toBe("completed");
    expect(result.results.list!.tokens).toMatchObject([
      { instanceId: "shark_first", light: { type: "custom", bright: 0, dim: 10, active: false } },
      { instanceId: "shark_second", light: { type: "torch", bright: 20, dim: 20, active: true } },
    ]);
    const saved = JSON.parse(f.storage.get(path)!);
    expect(saved.walls).toEqual(walls);
    expect(saved.markers[0]).toMatchObject(map.markers[0]!);
    expect(saved.markers[1]).toEqual(map.markers[1]);
    expect(saved.markers[0].light).toMatchObject({ bright: 0, dim: 10, active: false });

    const enabled = await execute("enable", [{ ...disable, input: { ...disable.input, active: true } }]);
    expect(enabled.status, enabled.error).toBe("completed");
    expect(enabled.results.disable!.light).toMatchObject({ bright: 0, dim: 10, active: true });
    const invalid = await execute("invalid", [{ ...configure, input: { ...configure.input, dim: -1 } }]);
    expect(invalid.error).toMatch(/radius must be between/i);
    const missing = await execute("missing", [{ ...configure, input: { ...configure.input, instanceId: "shark" } }]);
    expect(missing.error).toMatch(/instance with ID.*found 0/i);
  });

  it("withholds lights from the projection while off or on the DM layer", () => {
    const light = changeTokenLight(undefined, { bright: 0, dim: 10 });
    expect(tokenLightRange({ id: "token", light })).toBe(10);
    expect(projectedTokenLight({ id: "token", light, layer: "DM" })).toBeUndefined();
    expect(projectedTokenLight({ id: "token", light: { ...light, active: false }, lightBright: 60 })).toBeUndefined();
    expect(tokenLightRange({ id: "token", lightBright: 5, lightDim: 10 })).toBe(15);
  });
});
