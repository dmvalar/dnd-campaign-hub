import { describe, expect, it } from "vitest";
import { _flushMapSave, replaceMapDimLightZones, saveMapAnnotations } from "../../src/map/MapPersistence";
import { MAP_SCHEMA_VERSION } from "../../src/map/MapFactory";
import { authoringFixture } from "./fixture";

const points = [{ x: 20, y: 40 }, { x: 130, y: 60 }, { x: 90, y: 95 }, { x: 130, y: 150 }, { x: 20, y: 150 }];

async function zoneFixture() {
  const fixture = await authoringFixture();
  const mapId = "emerald";
  const mapPath = `${fixture.campaignPath}/Grotto.md`;
  const annotations = `.custom-obsidian/plugins/dnd-campaign-hub/map-annotations/${mapId}.json`;
  const map = {
    mapId, schemaVersion: 4, imageFile: "Assets/goblin.png", dimensions: { width: 200, height: 200 },
    markers: [{ id: "shark", position: { x: 10, y: 10 } }],
    walls: [{ id: "door", type: "door", open: false }],
    fogOfWar: { enabled: true, regions: [{ type: "hide" }] },
    lightSources: [{ id: "torch", active: true }],
  };
  fixture.addNote(mapPath, `---\nmap_id: ${mapId}\n---\n# Grotto\n`);
  fixture.storage.set(annotations, JSON.stringify(map));
  const execute = (requestId: string, operations: unknown[], dryRun = false) =>
    fixture.api.execute({ schemaVersion: 1, requestId, campaignPath: fixture.campaignPath, operations, dryRun });
  return { ...fixture, mapId, mapPath, annotations, map, execute, readMap: () => JSON.parse(fixture.storage.get(annotations)!) };
}

describe("dim-light zone authoring", () => {
  it("shares the UI persistence path and preserves pending walls, fog, tokens and lights", async () => {
    const f = await zoneFixture();
    const operations = [
      { id: "create", type: "create_dim_light_zone", input: { mapPath: f.mapPath, name: "Algae", points } },
      { id: "edit", type: "edit_dim_light_zone", input: { mapPath: f.mapPath, zoneId: { $ref: "create.zoneId" }, active: false } },
    ];
    const preview = await f.execute("preview", operations, true);
    expect(preview.status, preview.error).toBe("preview");
    expect(f.readMap()).toEqual(f.map);

    const el = { querySelector: () => null } as unknown as HTMLElement;
    const walls = [{ ...f.map.walls[0], open: true }];
    const staleMap = { ...f.map, walls };
    saveMapAnnotations(f.plugin, staleMap, el);
    const response = await f.execute("apply", operations);
    expect(response.status, response.error).toBe("completed");
    const zoneId = response.results.create!.zoneId;
    const zones = [{ id: zoneId, name: "Algae", active: false, points }];
    expect(response.results.edit!.zones).toEqual(zones);
    expect(f.readMap()).toMatchObject({ ...f.map, schemaVersion: MAP_SCHEMA_VERSION, walls, dimLightZones: zones });

    const updated = [{ ...zones[0]!, name: "Bioluminescence", active: true }];
    await replaceMapDimLightZones(f.plugin, f.mapId, zones, updated);
    saveMapAnnotations(f.plugin, staleMap, el);
    await _flushMapSave(f.plugin, f.mapId);
    const listed = await f.execute("list", [{ id: "list", type: "list_dim_light_zones", input: { mapPath: f.mapPath } }]);
    expect(listed.status, listed.error).toBe("completed");
    expect(listed.results.list!.zones).toEqual(updated);

    const removed = await f.execute("remove", [{ id: "remove", type: "remove_dim_light_zone", input: { mapPath: f.mapPath, zoneId } }]);
    expect(removed.status, removed.error).toBe("completed");
    expect(f.readMap()).toMatchObject({ ...f.map, schemaVersion: MAP_SCHEMA_VERSION, walls, dimLightZones: [] });
  });

  it("rejects crossing edges, out-of-bounds vertices, missing zone IDs and maps outside the note", async () => {
    const f = await zoneFixture();
    const failures = [
      { type: "create_dim_light_zone", input: { name: "Crossing", points: [points[0], points[3], points[4], points[1]] }, error: /edges cannot cross/i },
      { type: "create_dim_light_zone", input: { name: "Too far", points: [{ x: 201, y: 0 }, ...points] }, error: /inside the map/i },
      { type: "edit_dim_light_zone", input: { zoneId: "unknown", active: false }, error: /zone not found/i },
      { type: "list_dim_light_zones", input: { mapId: "foreign" }, error: /not linked/i },
    ];
    for (const [index, { type, input, error }] of failures.entries()) {
      const response = await f.execute(`bad-${index}`, [{ id: "test", type, input: { mapPath: f.mapPath, ...input } }]);
      expect(response.status).toBe("failed");
      expect(response.error).toMatch(error);
    }
    expect(f.readMap()).toEqual(f.map);
  });
});
