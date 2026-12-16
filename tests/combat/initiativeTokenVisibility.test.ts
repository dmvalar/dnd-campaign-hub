import { describe, expect, it, vi } from "vitest";
import { CombatTracker } from "../../src/combat/CombatTracker";
import { MapController } from "../../src/map/MapController";
import { loadMapAnnotations } from "../../src/map/MapPersistence";
import { authoringFixture } from "../automation/fixture";

describe("initiative token visibility", () => {
  it("uses exact map and instance IDs and preserves a saved combat and manual hiding across layer changes", async () => {
    const f = await authoringFixture();
    f.plugin.loadMapAnnotations = id => loadMapAnnotations(f.plugin, id);
    const tracker = f.plugin.combatTracker;
    const map = "grotto";
    const mapConfig = {
      mapId: map, markers: [
        { id: "shark-a", markerId: "moonshark", layer: "DM" },
        { id: "shark-b", markerId: "moonshark", layer: "Player" },
      ],
    };
    const controller = f.plugin.mapController = new MapController(f.plugin);
    controller.recordMapSave(map, mapConfig);
    controller.recordMapSave("other-map", { markers: [{ id: "shark-b", layer: "DM" }] });
    await tracker.startFromEncounter("Grotto", [
      { name: "Moonshark", count: 2, hp: 24, tokenId: "moonshark", initiative: 20, fixedInitiative: true },
      { name: "Unlinked watcher", count: 1, hp: 15, initiative: 5, fixedInitiative: true },
    ], [], false);
    const [first, second, unlinked] = tracker.getState()!.combatants;
    expect(tracker.linkCombatantToMap(first!.id, map, "shark-a")).toBe(true);
    expect(tracker.linkCombatantToMap(second!.id, map, "shark-b")).toBe(true);
    tracker.rollAllInitiative();
    const visible = (combat = tracker) => combat.getState()!.combatants.filter(c => combat.isVisibleToPlayers(c)).map(c => c.id);
    expect(visible()).toEqual([second!.id, unlinked!.id]);
    const before = tracker.getState();
    const changed = vi.fn();
    const combatChanged = vi.fn();
    tracker.onMapVisibilityChange(changed);
    tracker.onChange(combatChanged);

    mapConfig.markers[0]!.layer = "Player";
    controller.recordMapSave(map, mapConfig);
    expect(changed).toHaveBeenCalledOnce();
    expect(combatChanged).not.toHaveBeenCalled();
    expect(tracker.getState()).toEqual(before);
    expect(visible()).toEqual([first!.id, second!.id, unlinked!.id]);
    tracker.toggleHidden(first!.id);
    expect(visible()).toEqual([second!.id, unlinked!.id]);

    mapConfig.markers[0]!.layer = "DM";
    controller.recordMapSave(map, mapConfig);
    tracker.toggleHidden(first!.id);
    expect(visible()).toEqual([second!.id, unlinked!.id]);
    await tracker.saveCombat();
    f.storage.set(`.custom-obsidian/plugins/dnd-campaign-hub/map-annotations/${map}.json`, JSON.stringify(mapConfig));

    f.plugin.mapController = new MapController(f.plugin);
    const resumed = new CombatTracker(f.app, f.plugin);
    expect(resumed.resumeCombat("Grotto")).toBe(true);
    expect(visible(resumed)).toEqual([unlinked!.id]); // Wait for the linked map before showing linked creatures.
    await vi.waitFor(() => expect(visible(resumed)).toEqual([second!.id, unlinked!.id]));
    expect(resumed.getState()).toEqual(tracker.getState());
  });

  it("keeps a live group layer authoritative when an older disk read completes later", async () => {
    const f = await authoringFixture();
    let finishRead!: (value: unknown) => void;
    f.plugin.loadMapAnnotations = vi.fn(() => new Promise(resolve => { finishRead = resolve; }));
    const controller = new MapController(f.plugin);
    const listener = vi.fn();
    controller.onTokenVisibilityChange(listener);
    expect(controller.getTokenVisibility("grotto", "shark")).toBe("loading");
    const member = { id: "shark", layer: "Player" };
    const group = { id: "group", layer: "DM", tokenGroup: { members: [member] } };
    controller.recordMapSave("grotto", { markers: [group] });
    finishRead({ markers: [member] });
    await Promise.resolve();
    expect(controller.getTokenVisibility("grotto", "shark")).toBe("dm");
    controller.recordMapSave("grotto", { markers: [group] });
    expect(listener).toHaveBeenCalledOnce();
    group.layer = "Player";
    controller.recordMapSave("grotto", { markers: [group] });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(controller.getTokenVisibility("grotto", "shark")).toBe("visible");
  });
});
