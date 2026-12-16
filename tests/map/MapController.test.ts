import { describe, expect, it, vi } from "vitest";
import { MapController, type MapHandle } from "../../src/map/MapController";
import type { MarkerDefinition, MarkerReference } from "../../src/marker/MarkerTypes";
import { authoringFixture } from "../automation/fixture";
import { _flushMapSave, loadMapAnnotations, saveMapAnnotations } from "../../src/map/MapPersistence";

const encounterPath = "ttrpgs/Keep/Encounter.md";

function placed(id: string, markerId = "goblin", extra: Partial<MarkerReference> = {}): MarkerReference {
  return { id, markerId, position: { x: 35, y: 35 }, placedAt: 1, ...extra };
}

async function fixture(markers: MarkerReference[] = []) {
  const f = await authoringFixture();
  const handle: MapHandle = {
    mapId: "battle-map",
    config: { mapId: "battle-map", type: "battlemap", gridSize: 70, markers },
    el: { isConnected: true } as HTMLElement,
    saveToHistory: vi.fn(), redrawAnnotations: vi.fn(), syncPlayerView: vi.fn(), save: vi.fn(),
  };
  const controller = new MapController(f.plugin);
  controller.register(handle);
  const start = (withToken = true) => f.plugin.combatTracker.startFromEncounter(
    "Gate defense", [{ name: "Goblin", count: 2, tokenId: withToken ? "goblin" : undefined, initiative: 10, hp: 7 }],
    [], false, encounterPath,
  );
  const addDefinition = async (id: string, name = "Goblin") => {
    const def: MarkerDefinition = { id, name, type: "creature", icon: "G", backgroundColor: "#321234", createdAt: 1, updatedAt: 1 };
    await f.plugin.markerLibrary.setMarker(def);
  };
  const createPositioner = () => {
    let index = 1;
    return () => ({ x: 35 + 70 * index++, y: 105 });
  };
  const importTokens = () => controller.importEncounterTokens(handle.el, createPositioner);
  return { ...f, controller, handle, start, addDefinition, importTokens };
}

describe("quick token placement", () => {
  it("arms only the chosen map's up-to-date renderer, rejecting changes from another renderer before the click", async () => {
    const f = await fixture();
    Object.assign(f.app.workspace, { iterateAllLeaves: () => {} });
    const viewport = { isConnected: true, ownerDocument: {}, getClientRects: () => [1], scrollIntoView: vi.fn() } as unknown as HTMLElement;
    const arm = vi.fn<NonNullable<MapHandle["quickPlacement"]>["arm"]>(() => vi.fn());
    const oldArm = vi.fn(arm);
    const otherArm = vi.fn(arm);
    const { controller, handle } = f;
    controller.register({ ...handle, mapId: "other-map", config: {}, quickPlacement: { viewport, loadedRevision: 0, arm: otherArm } });
    controller.register({ ...handle, quickPlacement: { viewport, loadedRevision: 0, arm } });
    controller.register({ ...handle, config: {}, quickPlacement: { viewport, loadedRevision: 0, arm: oldArm } });

    const updatedWall = { id: "fresh-wall", start: { x: 0, y: 0 }, end: { x: 35, y: 35 } };
    handle.config.walls = [updatedWall];
    const el = { querySelector: () => null } as unknown as HTMLElement;
    saveMapAnnotations(f.plugin, handle.config, el);
    controller.recordMapSave(handle.mapId, handle.config);

    const dmRequest = controller.startQuickTokenPlacement();
    expect(controller.armQuickTokenPlacement(dmRequest, handle.mapId, "rival", "DM")).toBe(true);
    expect(arm).toHaveBeenCalledWith("rival", "DM", expect.any(Function), expect.any(Function));
    expect(oldArm).not.toHaveBeenCalled();
    expect(otherArm).not.toHaveBeenCalled();
    expect(arm.mock.calls[0]![2]()).toBe(true);
    handle.config.markers.push(placed("rival-instance", "rival", { layer: "DM" }));
    saveMapAnnotations(f.plugin, handle.config, el);
    controller.recordMapSave(handle.mapId, handle.config);
    await _flushMapSave(f.plugin, handle.mapId);
    expect(await loadMapAnnotations(f.plugin, handle.mapId)).toMatchObject({
      walls: [updatedWall], markers: [{ id: "rival-instance", layer: "DM" }],
    });

    const playerRequest = controller.startQuickTokenPlacement();
    expect(controller.armQuickTokenPlacement(dmRequest, "other-map", "rival", "Player")).toBe(false);
    expect(controller.armQuickTokenPlacement(playerRequest, handle.mapId, "rival", "Player")).toBe(true);
    const playerClaim = arm.mock.calls[1]![2];
    controller.recordMapSave(handle.mapId, {});
    expect(playerClaim()).toBe(false);
    controller.cancelQuickTokenPlacement();
    expect(arm.mock.results[1]!.value).toHaveBeenCalledOnce();
  });
});

describe("encounter token import", () => {
  it("invalidates a captured renderer even when its replacement has the same map and element", async () => {
    const f = await fixture();
    const { config, el } = f.handle;
    const isCurrent = f.controller.captureActiveRenderer(config, el)!;
    expect(isCurrent()).toBe(true);
    f.controller.register({ ...f.handle });
    expect(isCurrent()).toBe(false);
    expect(f.controller.captureActiveRenderer(config, el)?.()).toBe(true);
  });

  it("keeps exact marker ids and numeric-label colors when reimporting after initiative order changes", async () => {
    const prepared = placed("prepared-goblin");
    const f = await fixture([prepared]);
    await f.addDefinition("goblin");
    await f.start();
    expect(await f.importTokens()).toEqual({ added: 1, linked: 1, unchanged: 0, failed: 0 });
    const tracker = f.plugin.combatTracker;
    const combatants = tracker.getState()!.combatants;
    expect(combatants.map(({ display, borderColor }) => [display, borderColor]))
      .toEqual([["Goblin 1", "#ff0000"], ["Goblin 2", "#3399ff"]]);
    expect(f.handle.config.markers).toMatchObject(combatants.map(c => ({ id: c.mapInstanceId, combatantId: c.id, borderColor: c.borderColor })));
    expect(prepared.position).toEqual({ x: 35, y: 35 });
    const before = structuredClone(f.handle.config.markers);
    tracker.setInitiative(combatants[1]!.id, 23);
    expect(tracker.getState()!.combatants[0]!.id).toBe(combatants[1]!.id);
    expect(await f.importTokens()).toEqual({ added: 0, linked: 0, unchanged: 2, failed: 0 });
    expect(f.handle.config.markers).toEqual(before);
    expect(f.handle.save).toHaveBeenCalledOnce();
    expect(f.handle.saveToHistory).toHaveBeenCalledOnce();

    const next = tracker.addCombatant({ ...combatants[0]!, id: "map-added", display: "Goblin", borderColor: undefined,
      mapId: f.handle.mapId, mapInstanceId: "map-added-token" }, { forceColor: true });
    expect(next).toMatchObject({ display: "Goblin (Green)", borderColor: "#00cc44" });
  });

  it("reserves exact instances first, reuses a stale link, and ignores same-name definitions", async () => {
    const wrong = placed("wrong-prep", "other-goblin");
    const linked = placed("reserved-for-second", "goblin");
    const reusable = placed("old-prep", "goblin", { combatantId: "removed", combatEncounterPath: "prior.md" });
    const f = await fixture([wrong, linked, reusable]);
    await f.addDefinition("other-goblin");
    await f.addDefinition("goblin");
    await f.start();
    const tracker = f.plugin.combatTracker;
    const [first, second] = tracker.getState()!.combatants;
    tracker.linkCombatantToMap(second!.id, f.handle.mapId, linked.id, "#3399ff");
    expect(await f.importTokens()).toEqual({ added: 0, linked: 2, unchanged: 0, failed: 0 });
    expect(wrong.combatantId).toBeUndefined();
    expect(linked).toMatchObject({ combatantId: second!.id, borderColor: "#3399ff" });
    expect(reusable).toMatchObject({ combatantId: first!.id, borderColor: "#ff0000", combatEncounterPath: encounterPath });
    expect(f.handle.config.markers).toHaveLength(3);
  });

  it("resolves a note's token without claiming a same-named marker from another note", async () => {
    const wrong = placed("wrong-prep", "other");
    const f = await fixture([wrong]);
    const notePath = "ttrpgs/Keep/Goblin.md";
    f.addNote(notePath, "---\ntype: creature\ntoken_id: goblin\n---\n");
    await f.addDefinition("other");
    await f.addDefinition("goblin");
    await f.plugin.combatTracker.startFromEncounter("Gate defense", [{ name: "Goblin", count: 1, path: notePath }], [], true, encounterPath);
    expect(await f.importTokens()).toMatchObject({ added: 1, linked: 0 });
    expect(wrong.combatantId).toBeUndefined();
    expect(f.handle.config.markers[1]).toMatchObject({ markerId: "goblin" });
  });

  it("does not claim a live participant's marker when their older ownership metadata is ambiguous", async () => {
    const f = await fixture();
    await f.addDefinition("goblin");
    await f.start();
    const [first, second] = f.plugin.combatTracker.getState()!.combatants;
    const reserved = ["first-prepped", "second-prepped"].map(id => placed(id, "goblin", { combatantId: second!.id }));
    f.handle.config.markers.push(...reserved);
    expect(await f.importTokens()).toMatchObject({ added: 2, linked: 0 });
    expect(reserved.every(marker => marker.combatantId === second!.id)).toBe(true);
    expect(f.handle.config.markers[2]).toMatchObject({ combatantId: first!.id });
  });

  it.each(["another map", "another note", "a different renderer"])("rejects import and single placement for %s", async scenario => {
    const f = await fixture();
    await f.addDefinition("goblin");
    await f.start();
    const tracker = f.plugin.combatTracker;
    if (scenario === "another map") tracker.bindMap("other-map");
    if (scenario === "another note") f.handle.config.linkedEncounter = "prior.md";
    const state = tracker.getState()!;
    const result = scenario === "a different renderer"
      ? await f.controller.importEncounterTokens({ isConnected: true } as HTMLElement, vi.fn())
      : await f.importTokens();
    expect(result.reason).toBeTruthy();
    if (scenario !== "a different renderer") {
      expect(await f.controller.placeToken({ name: "Goblin", combatantId: state.combatants[0]!.id }))
        .toMatchObject({ success: false });
    }
    expect(f.handle.config.markers).toEqual([]);
    expect(tracker.getState()).toEqual(state);
  });

  it.each(["map", "encounter", "binding", "note link"])("rejects stale imports if the %s changes during definition creation", async scenario => {
    const f = await fixture();
    await f.start(false);
    const markerLibrary = f.plugin.markerLibrary;
    const original = markerLibrary.setMarker.bind(markerLibrary);
    vi.spyOn(markerLibrary, "setMarker").mockImplementationOnce(async definition => {
      if (scenario === "map") f.controller.register({ ...f.handle });
      if (scenario === "encounter") await f.start(false);
      if (scenario === "binding") f.plugin.combatTracker.bindMap("other-map");
      if (scenario === "note link") f.handle.config.linkedEncounter = "prior.md";
      await original(definition);
    });
    expect(await f.importTokens()).toMatchObject({ added: 0, linked: 0, reason: expect.stringContaining("changed") });
    expect(f.handle.config.markers).toEqual([]);
    expect(f.plugin.combatTracker.getState()!.combatants.every(c => !c.mapInstanceId)).toBe(true);
    expect(f.handle.saveToHistory).not.toHaveBeenCalled();
  });
});
