import { describe, expect, it } from "vitest";
import { AgentContentApi } from "../../src/automation/AgentContentApi";
import { getMapAnnotationPath, loadMapAnnotations } from "../../src/map/MapPersistence";
import { buildMapInlineMarkdown } from "../../src/map/InlineMapBlock";
import { quickAddTargetMaps, suggestedQuickAddMarkers } from "../../src/scene/quickAddTokenLinks";
import { readQuickAddTokenScene, saveQuickAddTokenChange } from "../../src/scene/quickAddTokens";
import { authoringFixture, fullBatch } from "./fixture";

describe("Quick Add Token authoring", () => {
  it("shares the reserve between local edits and the agent after reload, leaving map instances and markers intact", async () => {
    const f = await authoringFixture();
    const scene = f.addNote(`${f.campaignPath}/Scene 1 - The Gate.md`, "---\r\ntype: scene # keep this\r\n---\r\n\r\nGate details.\r\n");
    const markers = () => f.plugin.markerLibrary.getAllMarkers();
    for (const [id, name] of [["first", "First Rival"], ["second", "Second Rival"], ["third", "Third Rival"]] as const) {
      await f.plugin.markerLibrary.setMarker({
        id, name, type: "npc", icon: "", backgroundColor: "#111111", imageFile: "Assets/goblin.png", updatedAt: 1, createdAt: 1,
      });
    }
    const widgetId = "manual-reserve";
    await saveQuickAddTokenChange(f.app, scene, { type: "create", widgetId }, markers);
    await saveQuickAddTokenChange(f.app, scene, { type: "add", widgetId, markerIds: ["first", "second"] }, markers);
    const { sceneId } = readQuickAddTokenScene(f.read(scene));
    await f.renameFile(scene, `${f.campaignPath}/Scene 1 - The New Gate.md`);
    const api = new AgentContentApi(f.plugin);
    const request = {
      schemaVersion: 1, requestId: "add-rival", campaignPath: f.campaignPath,
      operations: [{ id: "add", type: "add_quick_add_tokens", input: { sceneId, widgetId, markerNames: ["Third Rival"] } }],
    };
    const added = await api.execute(request);
    expect(added.status, added.error).toBe("completed");
    expect(added.results.add).toMatchObject({
      notePath: scene.path, sceneId, widgetId, widgets: [{ widgetId, markerIds: ["first", "second", "third"] }],
    });
    const repeat = await api.execute({ ...request, requestId: "repeat-add" });
    expect(repeat.results).toEqual(added.results);
    expect(repeat.files).toEqual([]);

    const mapPath = getMapAnnotationPath(f.plugin, "gate");
    const map = JSON.stringify({ mapId: "gate", walls: [{ id: "new-wall" }],
      markers: [{ id: "already-placed", markerId: "third", layer: "DM", position: { x: 35, y: 35 } }] });
    f.storage.set(mapPath, map);
    await saveQuickAddTokenChange(f.app, scene, { type: "remove", widgetId, markerIds: ["third"] }, markers);
    const reload = await new AgentContentApi(f.plugin).execute({
      ...request, requestId: "reload", operations: [{ id: "list", type: "list_quick_add_token_widgets", input: { sceneId } }],
    });
    expect(reload.status, reload.error).toBe("completed");
    expect(reload.results.list).toMatchObject({ widgets: [{ widgetId, markerIds: ["first", "second"] }] });
    expect(f.storage.get(mapPath)).toBe(map);
    expect(f.plugin.markerLibrary.getMarker("third")?.imageFile).toBe("Assets/goblin.png");
    expect(f.read(scene)).toContain("type: scene # keep this\r\n");
    expect(f.read(scene)).toContain("Gate details.\r\n");
  });

  it("creates and reorders a reserve through batch references, rejecting invalid IDs and ambiguous names", async () => {
    const f = await authoringFixture();
    const scenePath = `${f.campaignPath}/Scene 1 - The Gate.md`;
    f.addNote(scenePath, "---\ntype: scene\n---\n");
    for (const id of ["captain-a", "captain-b"]) {
      await f.plugin.markerLibrary.setMarker({
        id, name: "Captain", type: "npc", icon: "", backgroundColor: "#111111", updatedAt: 1, createdAt: 1,
      });
    }
    const request = { schemaVersion: 1, campaignPath: f.campaignPath };
    const response = await f.api.execute({ ...request, requestId: "setup-reserve", operations: [
      { id: "create", type: "create_quick_add_token_widget", input: { scenePath } },
      { id: "add", type: "add_quick_add_tokens", input: {
        sceneId: { $ref: "create.sceneId" }, widgetId: { $ref: "create.widgetId" }, markerIds: ["captain-a", "captain-b"],
      } },
      { id: "reorder", type: "reorder_quick_add_tokens", input: {
        sceneId: { $ref: "create.sceneId" }, widgetId: { $ref: "create.widgetId" }, markerIds: ["captain-b", "captain-a"],
      } },
    ] });
    expect(response.status, response.error).toBe("completed");
    const { sceneId, widgetId } = response.results.create!;
    expect(response.results.reorder).toMatchObject({ widgets: [{ widgetId, markerIds: ["captain-b", "captain-a"] }] });
    const base = { sceneId, widgetId };
    for (const [input, error] of [
      [{ ...base, markerNames: ["Captain"] }, "is ambiguous"],
      [{ ...base, markerIds: ["bad-marker"] }, "Marker ID not found"],
      [{ ...base, widgetId: "bad-widget", markerIds: ["captain-a"] }, "widget not found"],
      [{ ...base, sceneId: "bad-scene", markerIds: ["captain-a"] }, "Scene ID not found"],
    ] as const) {
      const invalid = await f.api.execute({ ...request, requestId: crypto.randomUUID(), operations: [
        { id: "add", type: "add_quick_add_tokens", input },
      ] });
      expect(invalid).toMatchObject({ status: "failed", error: expect.stringContaining(error) });
    }
  });

  it("suggests markers from scene characters and encounters and resolves both linked maps once", async () => {
    const f = await authoringFixture();
    const batch = await f.api.execute(fullBatch(f.campaignPath));
    expect(batch.status, batch.error).toBe("completed");
    const { scene, map, npc, monster } = batch.results;
    const file = f.app.vault.getAbstractFileByPath(scene!.notePath) as import("obsidian").TFile;
    f.plugin.loadMapAnnotations = id => loadMapAnnotations(f.plugin, id);
    f.storage.set(getMapAnnotationPath(f.plugin, "second-map"), JSON.stringify({ name: "Bridge", imageFile: f.image.path }));
    const content = f.read(file) + "\n" + buildMapInlineMarkdown({ mapId: "second-map" });
    expect(await quickAddTargetMaps(f.plugin, file, content)).toEqual([
      { id: map!.mapId, name: "Keep Battlemap" }, { id: "second-map", name: "Bridge" },
    ]);
    expect(suggestedQuickAddMarkers(f.plugin, file, content)).toEqual(new Set([npc!.tokenId, monster!.tokenId]));
  });
});
