import { describe, expect, it, vi } from "vitest";
import { authoringFixture } from "../automation/fixture";
import { MapInitiativeBridge } from "../../src/map/MapInitiativeBridge";
import { MapController, type MapHandle } from "../../src/map/MapController";
import type { Combatant } from "../../src/combat/types";
import type { MarkerDefinition, MarkerReference } from "../../src/marker/MarkerTypes";

const base = (fields: Partial<Combatant> = {}): Combatant => ({
  id: crypto.randomUUID(), name: "Goblin", display: "Goblin", initiative: 0, modifier: 2,
  currentHP: 7, maxHP: 7, tempHP: 0, ac: 15, currentAC: 15,
  player: false, friendly: false, hidden: false, statuses: [], ...fields,
});

async function fixture(type: MarkerDefinition["type"] = "creature") {
  const f = await authoringFixture();
  Object.assign(f.plugin, { encounterBuilder: { getStatblocksPluginCreatures: vi.fn(async () => []) } });
  await f.plugin.combatTracker.startFromEncounter("Gate defense", [], [], true, "ttrpgs/Keep/Encounter.md");
  const definition: MarkerDefinition = { id: "goblin", name: "Goblin", type, icon: "G", backgroundColor: "#123456", createdAt: 1, updatedAt: 1 };
  await f.plugin.markerLibrary.setMarker(definition);
  const marker: MarkerReference = { id: "placed-goblin", markerId: definition.id, position: { x: 70, y: 70 }, placedAt: 1, layer: "Player" };
  const handle: MapHandle = {
    mapId: "gate-map", config: { mapId: "gate-map", type: "battlemap", gridSize: 70, markers: [marker] },
    el: { isConnected: true } as HTMLElement, saveToHistory: vi.fn(), redrawAnnotations: vi.fn(), syncPlayerView: vi.fn(), save: vi.fn(),
  };
  let active: MapHandle | null = handle;
  const confirm = vi.fn(async () => true);
  const bridge = new MapInitiativeBridge(f.plugin, () => active, confirm);
  return { ...f, definition, marker, handle, confirm, bridge, setActive: (next: MapHandle | null) => { active = next; } };
}

describe("map token initiative confirmation", () => {
  it("adds a newly placed duplicate using a free live-tracker color and exact instance link", async () => {
    const f = await fixture();
    f.plugin.combatTracker.addCombatant(base({ display: "Goblin (Red)", colorName: "Red" }));
    f.plugin.combatTracker.addCombatant(base({ display: "Goblin (Green)", colorName: "Green" }));
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("added");
    const added = f.plugin.combatTracker.getState()!.combatants.find(combatant => combatant.mapInstanceId === f.marker.id)!;
    expect(added).toMatchObject({ display: "Goblin (Blue)", borderColor: "#3399ff", mapId: f.handle.mapId, tokenId: f.definition.id });
    expect(f.marker).toMatchObject({ combatantId: added.id, borderColor: "#3399ff", combatEncounterPath: "ttrpgs/Keep/Encounter.md" });
    expect(f.handle.config.linkedEncounter).toBe("ttrpgs/Keep/Encounter.md");
    expect(f.plugin.combatTracker.getState()!.mapId).toBe(f.handle.mapId);
    expect(f.confirm).toHaveBeenCalledWith("Goblin", "Gate defense", true);
    expect(f.handle.save).toHaveBeenCalledOnce();
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("ignored");
    expect(f.confirm).toHaveBeenCalledOnce();
  });

  it("declining leaves token contents, tracker and map links unchanged", async () => {
    const f = await fixture();
    f.confirm.mockResolvedValue(false);
    const before = f.plugin.combatTracker.getState();
    const markerBefore = structuredClone(f.marker);
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("declined");
    expect(f.plugin.combatTracker.getState()).toEqual(before);
    expect(f.marker).toEqual(markerBefore);
    expect(f.handle.config.linkedEncounter).toBeUndefined();
    expect(f.handle.save).not.toHaveBeenCalled();
  });

  it.each(["different note", "different bound map", "regional map", "no combat", "noncombat token"])("does not offer an unrelated %s", async scenario => {
    const f = await fixture();
    if (scenario === "different note") f.handle.config.linkedEncounter = "ttrpgs/Other/Encounter.md";
    if (scenario === "different bound map") f.plugin.combatTracker.bindMap("other-map");
    if (scenario === "regional map") f.handle.config.type = "regional";
    if (scenario === "no combat") await f.plugin.combatTracker.endCombat();
    if (scenario === "noncombat token") await f.plugin.markerLibrary.setMarker({ ...f.definition, type: "poi" });
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("ignored");
    expect(f.confirm).not.toHaveBeenCalled();
  });

  it.each(["map closed", "map replaced", "token removed", "token restored from history", "encounter restarted", "map relinked"])("ignores accepted stale prompts when %s", async scenario => {
    const f = await fixture();
    let answer!: (accepted: boolean) => void;
    f.confirm.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    const pending = f.bridge.tokenPlaced(f.marker.id);
    await vi.waitFor(() => expect(f.confirm).toHaveBeenCalledOnce());
    if (scenario === "map closed") f.setActive(null);
    if (scenario === "map replaced") f.setActive({ ...f.handle });
    if (scenario === "token removed") f.handle.config.markers = [];
    if (scenario === "token restored from history") f.handle.config.markers = [structuredClone(f.marker)];
    if (scenario === "encounter restarted") await f.plugin.combatTracker.startFromEncounter("Gate defense", [], [], true, "ttrpgs/Keep/Encounter.md");
    if (scenario === "map relinked") f.handle.config.linkedEncounter = "ttrpgs/Elsewhere/Encounter.md";
    answer(true);
    expect(await pending).toBe("stale");
    expect(f.plugin.combatTracker.getState()!.combatants).toEqual([]);
    expect(f.handle.save).not.toHaveBeenCalled();
  });

  it("deduplicates repeated events and serializes several placements against current colors", async () => {
    const f = await fixture();
    const second = { ...f.marker, id: "second-goblin" };
    f.handle.config.markers.push(second);
    const first = f.bridge.tokenPlaced(f.marker.id);
    expect(f.bridge.tokenPlaced(f.marker.id)).toBe(first);
    expect(await Promise.all([first, f.bridge.tokenPlaced(second.id)])).toEqual(["added", "added"]);
    expect(f.plugin.combatTracker.getState()!.combatants.map(combatant => combatant.display).sort()).toEqual(["Goblin (Blue)", "Goblin (Red)"]);
    expect(f.marker.borderColor).not.toBe(second.borderColor);
    expect(f.confirm).toHaveBeenCalledTimes(2);
  });

  it("uses live note HP including zero, temporary HP, AC and initiative modifier", async () => {
    const f = await fixture("npc");
    f.addNote("ttrpgs/Keep/NPCs/Goblin.md", "---\ntype: npc\nname: Goblin\ntoken_id: goblin\nhp: 0\nhp_max: 31\nthp: 4\nac: 17\ninit_bonus: 5\n---\n");
    f.marker.layer = "DM";
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("added");
    expect(f.plugin.combatTracker.getState()!.combatants[0]).toMatchObject({
      currentHP: 0, maxHP: 31, tempHP: 4, ac: 17, modifier: 5, friendly: true,
      notePath: "ttrpgs/Keep/NPCs/Goblin.md",
    });
  });

  it("automatically reveals a token added from the DM layer when the token moves to the Player layer", async () => {
    const f = await fixture();
    const controller = f.plugin.mapController = new MapController(f.plugin);
    f.marker.layer = "DM";
    controller.register(f.handle);
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("added");
    const tracker = f.plugin.combatTracker;
    const [entry] = tracker.getState()!.combatants;
    expect(entry!.hidden).toBe(false);
    expect(tracker.getCombatantMapVisibility(entry!)).toBe("dm");
    expect(tracker.isVisibleToPlayers(entry!)).toBe(false);

    f.marker.layer = "Player";
    controller.recordMapSave(f.handle.mapId, f.handle.config);
    expect(tracker.isVisibleToPlayers(entry!)).toBe(true);
  });

  it("loads a generated token's source note without a frontmatter token id", async () => {
    const f = await fixture();
    const path = "ttrpgs/Keep/LegacyGoblin.md";
    f.addNote(path, "---\nplugin_type: creature\nname: Goblin\nhp: 19\nac: 17\n---\n");
    await f.plugin.markerLibrary.setMarker({ ...f.definition, combatNotePath: path });
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("added");
    expect(f.plugin.combatTracker.getState()!.combatants[0]).toMatchObject({ name: "Goblin", notePath: path, currentHP: 19, ac: 17 });
  });

  it("links a player's existing row instead of creating a second PC or replacing its current stats", async () => {
    const f = await fixture("player");
    const existing = f.plugin.combatTracker.addCombatant(base({ player: true, tokenId: f.definition.id, currentHP: 0, tempHP: 7 }))!;
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("linked");
    expect(f.plugin.combatTracker.getState()!.combatants).toMatchObject([{ id: existing.id, currentHP: 0, tempHP: 7, mapId: f.handle.mapId, mapInstanceId: f.marker.id }]);
    expect(f.plugin.combatTracker.getState()!.combatants).toHaveLength(1);
    expect(f.marker.combatantId).toBe(existing.id);
  });

  it("does not bind a second placed token to a PC who already has a live map token", async () => {
    const f = await fixture("player");
    f.plugin.combatTracker.addCombatant(base({ player: true, tokenId: f.definition.id, mapId: f.handle.mapId, mapInstanceId: "existing-pc" }));
    f.handle.config.markers.push({ ...f.marker, id: "existing-pc" });
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("ignored");
    expect(f.plugin.combatTracker.getState()!.combatants).toHaveLength(1);
    expect(f.marker.combatantId).toBeUndefined();
  });

  it("undoes a map-origin addition and its tracker map binding in one tracker undo", async () => {
    const f = await fixture();
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("added");
    f.plugin.combatTracker.undoLastAction();
    expect(f.plugin.combatTracker.getState()!.combatants).toEqual([]);
    expect(f.plugin.combatTracker.getState()!.mapId).toBeUndefined();
  });

  it("revalidates the encounter after an asynchronous token note read", async () => {
    const f = await fixture();
    f.addNote("ttrpgs/Keep/NPCs/Goblin.md", "---\ntype: creature\nname: Goblin\ntoken_id: goblin\nhp: 7\n---\n");
    const read = vi.spyOn(f.app.vault, "read");
    const original = read.getMockImplementation()!;
    read.mockImplementationOnce(async file => {
      await f.plugin.combatTracker.startFromEncounter("Another combat", [], [], true, "other.md");
      return original(file);
    });
    expect(await f.bridge.tokenPlaced(f.marker.id)).toBe("stale");
    expect(f.plugin.combatTracker.getState()!.combatants).toEqual([]);
  });

  it("places tracker-origin tokens with exact links and no new-placement confirmation", async () => {
    const f = await fixture();
    f.handle.config.markers = [];
    const controller = new MapController(f.plugin);
    controller.register(f.handle);
    const notify = vi.spyOn(controller, "notifyTokenPlaced");
    const creature = f.plugin.combatTracker.addCombatant(base({ tokenId: f.definition.id }), { forceColor: true })!;
    const result = await controller.placeToken({ name: creature.name, tokenId: creature.tokenId, display: creature.display, combatantId: creature.id });
    expect(result.success).toBe(true);
    expect(f.handle.config.markers).toMatchObject([{ id: result.instanceId, combatantId: creature.id, borderColor: creature.borderColor }]);
    expect(f.plugin.combatTracker.getState()!.combatants[0]).toMatchObject({ mapId: f.handle.mapId, mapInstanceId: result.instanceId });
    expect(notify).not.toHaveBeenCalled();
    expect(await controller.placeToken({ name: creature.name, tokenId: creature.tokenId, display: creature.display, combatantId: creature.id,
      mapId: f.handle.mapId, mapInstanceId: result.instanceId })).toMatchObject({ success: false });
  });
});
