import { beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile } from "obsidian";
import { CombatTracker } from "../../src/combat/CombatTracker";

vi.mock("obsidian", () => {
  class TFile {}
  class TFolder {}
  return {
    Notice: vi.fn(),
    TFile,
    TFolder,
  };
});

type PartyMember = {
  name: string;
  level: number;
  hp: number;
  ac: number;
  notePath?: string;
  tokenId?: string;
  initBonus?: number;
  thp?: number;
};

type EncounterCreature = {
  name: string;
  count: number;
  initiative?: number;
  initiativeCounts?: number[];
  fixedInitiative?: boolean;
  hp?: number;
  ac?: number;
  cr?: string;
  path?: string;
  isTrap?: boolean;
  trapPath?: string;
  isFriendly?: boolean;
  isHidden?: boolean;
};

function createTracker() {
  const app: any = {
    vault: {
      getAbstractFileByPath: vi.fn(() => null),
      read: vi.fn(async () => ""),
    },
    metadataCache: {
      getFileCache: vi.fn(() => null),
    },
  };

  const plugin: any = {
    partyManager: {
      rollPlayerInitiatives: 1,
    },
    settings: {
      combatStates: {},
    },
    saveSettings: vi.fn(async () => {}),
  };

  return { tracker: new CombatTracker(app, plugin), app, plugin };
}

async function seedCombat(
  tracker: CombatTracker,
  creatures: EncounterCreature[],
  partyMembers: PartyMember[] = [],
): Promise<string[]> {
  await tracker.startFromEncounter("Test Encounter", creatures as any, partyMembers as any, false);
  const state = tracker.getState();
  if (!state) throw new Error("Expected combat state");
  return state.combatants.map((c) => c.id);
}

async function seedLinkedPc(content: string) {
  const { tracker, app } = createTracker();
  const notePath = "Party/Aelar.md";
  const file = new TFile();
  const note = { content };
  const write = vi.fn((updated: string) => { note.content = updated; });
  const process = vi.fn(async (_file: TFile, update: (latest: string) => string) => {
    const updated = update(note.content);
    write(updated);
    return updated;
  });
  app.vault.getAbstractFileByPath.mockImplementation((path: string) => path === notePath ? file : null);
  app.vault.read.mockResolvedValue(content);
  app.vault.process = process;
  const [id] = await seedCombat(tracker, [], [{ name: "Aelar", level: 3, hp: 18, ac: 15, notePath }]);
  return { tracker, app, id: id!, file, note, process, write };
}

describe("combat/CombatTracker", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("allocates colors across encounter rows and later single and multiple additions", async () => {
    const { tracker } = createTracker();
    await tracker.startFromEncounter("Goblin Patrol", [
      { name: "Goblin", count: 1, colors: ["Red"], hp: 7 },
      { name: "Goblin", count: 1, colors: ["Green"], hp: 7 },
    ], [], true);
    const original = tracker.getState()!.combatants.map(entry => ({ id: entry.id, display: entry.display }));
    expect(original.map(entry => entry.display)).toEqual(["Goblin (Red)", "Goblin (Green)"]);
    expect(await tracker.addCreaturesFromEncounter("Reinforcements", [{ name: "Goblin", count: 1, hp: 7 }], false)).toBe(1);
    expect(await tracker.addCreaturesFromEncounter("More", [{ name: "Goblin", count: 1 }, { name: "Goblin", count: 2 }], true)).toBe(3);
    const state = tracker.getState()!;
    expect(state.combatants.map(entry => entry.display)).toEqual(["Goblin (Red)", "Goblin (Green)", "Goblin (Blue)", "Goblin (Yellow)", "Goblin (Purple)", "Goblin (Orange)"]);
    expect(state.combatants.slice(0, 2).map(entry => ({ id: entry.id, display: entry.display }))).toEqual(original);
  });

  it("allocates against the latest tracker after overlapping asynchronous additions", async () => {
    const { tracker } = createTracker();
    await tracker.startFromEncounter("Patrol", [{ name: "Goblin", count: 2 }], [], true);
    await Promise.all([
      tracker.addCreaturesFromEncounter("Wave One", [{ name: "Goblin", count: 2 }], true),
      tracker.addCreaturesFromEncounter("Wave Two", [{ name: "Goblin", count: 1 }], true),
    ]);
    const state = tracker.getState()!;
    expect(new Set(state.combatants.map(entry => entry.display)).size).toBe(5);
    expect(new Set(state.combatants.map(entry => entry.borderColor)).size).toBe(5);
  });

  it("does not append asynchronous additions after ending or replacing the combat", async () => {
    const { tracker } = createTracker();
    await tracker.startFromEncounter("Patrol", [{ name: "Goblin", count: 2 }], [], true);
    let release!: (modifier: number | null) => void;
    vi.spyOn(tracker as any, "readDexModifier").mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const adding = tracker.addCreaturesFromEncounter("Late", [{ name: "Goblin", count: 1, path: "Goblin.md" }], true);
    tracker.endCombat();
    await tracker.startFromEncounter("New Combat", [{ name: "Wolf", count: 1 }], [], true);
    release(0);
    expect(await adding).toBe(0);
    expect(tracker.getState()!.combatants.map(entry => entry.name)).toEqual(["Wolf"]);
  });

  it("keeps direct additions uniquely colored and preserves assigned identity through undo and resume", async () => {
    const { tracker } = createTracker();
    await tracker.startFromEncounter("Patrol", [{ name: "Goblin", count: 2 }], [], true);
    const base = tracker.getState()!.combatants[0]!;
    const added = tracker.addCombatant({ ...base, id: "extra", display: "Goblin" });
    expect(added).toMatchObject({ display: "Goblin (Green)", colorName: "Green", borderColor: "#00cc44" });
    expect(tracker.addCombatant({ ...base, id: "extra" })).toBeNull();
    expect(tracker.linkCombatantToMap("extra", "map-one", "token-instance")).toBe(true);
    expect(await tracker.saveCombat()).toBe(true);
    const identity = tracker.getCombatIdentity();
    expect(tracker.resumeCombat("Patrol")).toBe(true);
    expect(tracker.getCombatIdentity()).not.toBe(identity);
    expect(tracker.getState()!.combatants.find(entry => entry.id === "extra")).toMatchObject({
      display: "Goblin (Green)", borderColor: "#00cc44", mapId: "map-one", mapInstanceId: "token-instance",
    });
    const next = tracker.addCombatant({ ...base, id: "next", display: "Goblin" });
    expect(next?.display).toBe("Goblin (Yellow)");
    expect(tracker.undoLastAction()).toBe(true);
    expect(tracker.getState()!.combatants.some(entry => entry.id === "next")).toBe(false);
    expect(tracker.addCombatant({ ...base, id: "again", display: "Goblin" })?.display).toBe("Goblin (Yellow)");
  });

  it("prevents one token instance being linked to multiple combatants or a different bound map", async () => {
    const { tracker } = createTracker();
    const [first, second] = await seedCombat(tracker, [{ name: "Goblin", count: 2 }]);
    const identity = tracker.getCombatIdentity();
    expect(tracker.linkCombatantToMap(first!, "map-one", "token-one")).toBe(true);
    expect(tracker.linkCombatantToMap(second!, "map-one", "token-one")).toBe(false);
    expect(tracker.bindMap("map-two")).toBe(false);
    expect(tracker.linkCombatantToMap(second!, "map-two", "token-two")).toBe(false);
    expect(tracker.undoLastAction()).toBe(true);
    expect(tracker.getState()!.mapId).toBeUndefined();
    expect(tracker.getCombatIdentity()).toBe(identity);
  });

  it("adds a mapped creature atomically and supports explicit rebind/unlink with undo", async () => {
    const { tracker } = createTracker();
    await tracker.startFromEncounter("Patrol", [{ name: "Goblin", count: 1 }], [], true);
    const base = tracker.getState()!.combatants[0]!;
    const added = tracker.addCombatant({ ...base, id: "mapped", mapId: "map-one", mapInstanceId: "instance-one" }, { forceColor: true });
    expect(added).toMatchObject({ mapId: "map-one", mapInstanceId: "instance-one", display: "Goblin (Red)" });
    expect(tracker.getState()!.mapId).toBe("map-one");
    expect(tracker.getRecentActions()).toHaveLength(1);
    expect(tracker.addCombatant({ ...base, id: "duplicate", mapId: "map-one", mapInstanceId: "instance-one" })).toBeNull();
    expect(tracker.addCombatant({ ...base, id: "wrong-map", mapId: "map-two", mapInstanceId: "instance-two" })).toBeNull();
    expect(tracker.undoLastAction()).toBe(true);
    expect(tracker.getState()!.mapId).toBeUndefined();
    expect(tracker.getState()!.combatants).toHaveLength(1);
    tracker.addCombatant({ ...base, id: "mapped", mapId: "map-one", mapInstanceId: "instance-one" });
    expect(tracker.bindMap("map-two", true)).toBe(true);
    expect(tracker.getState()!.combatants.find(entry => entry.id === "mapped")?.mapId).toBeUndefined();
    expect(tracker.undoLastAction()).toBe(true);
    expect(tracker.getState()!.mapId).toBe("map-one");
    expect(tracker.getState()!.combatants.find(entry => entry.id === "mapped")?.mapInstanceId).toBe("instance-one");
    expect(tracker.unbindMap("map-two")).toBe(false);
    expect(tracker.unbindMap("map-one")).toBe(true);
    expect(tracker.getState()!.mapId).toBeUndefined();
    expect(tracker.undoLastAction()).toBe(true);
    expect(tracker.getState()!.combatants.find(entry => entry.id === "mapped")?.mapInstanceId).toBe("instance-one");
  });

  it("reserves imported token colors while retaining numeric labels", async () => {
    const { tracker } = createTracker();
    const [first, second] = await seedCombat(tracker, [{ name: "Goblin", count: 2 }]);
    expect(tracker.linkCombatantToMap(first!, "map", "one", "#ff0000")).toBe(true);
    expect(tracker.linkCombatantToMap(second!, "map", "two", "#ff0000")).toBe(true);
    const before = tracker.getState()!.combatants;
    expect(before.map(entry => entry.display)).toEqual(["Goblin 1", "Goblin 2"]);
    expect(before.map(entry => entry.borderColor)).toEqual(["#ff0000", "#3399ff"]);
    const added = tracker.addCombatant({ ...before[0]!, id: "third", mapInstanceId: "three", colorName: undefined, borderColor: undefined }, { forceColor: true });
    expect(added).toMatchObject({ display: "Goblin (Green)", borderColor: "#00cc44" });
    expect(tracker.linkCombatantToMap(first!, "map", "one", "#ffcc00")).toBe(true);
    expect(tracker.getState()!.combatants.find(entry => entry.id === first)?.borderColor).toBe("#ff0000");
  });

  it("rolls reinforcements against the current combat after asynchronous stat reads", async () => {
    const { tracker } = createTracker();
    await seedCombat(tracker, [{ name: "Goblin", count: 1 }]);
    let finish!: (modifier: number) => void;
    vi.spyOn(tracker as any, "readDexModifier").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const adding = tracker.addCreaturesFromEncounter("Reinforcements", [{ name: "Wolf", count: 1, path: "Wolf.md" }], true);
    vi.spyOn(tracker as any, "rollD20").mockReturnValue(12);
    tracker.rollAllInitiative();
    finish(3);
    await adding;
    expect(tracker.getState()!.combatants.find(entry => entry.name === "Wolf")?.initiative).toBe(15);
  });

  it("finishes saving the captured combat if the active encounter ends during persistence", async () => {
    const { tracker, plugin } = createTracker();
    await seedCombat(tracker, [{ name: "Goblin", count: 1 }]);
    let finish!: () => void;
    plugin.saveSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const saving = tracker.saveCombat();
    tracker.endCombat();
    finish();
    expect(await saving).toBe(true);
    expect(plugin.settings.combatStates["Test Encounter"].combatants[0].name).toBe("Goblin");
    expect(tracker.getState()).toBeNull();
  });

  it("honors incoming color naming without rolling initiative for dynamic traps", async () => {
    const { tracker } = createTracker();
    await seedCombat(tracker, [{ name: "Goblin", count: 1 }]);
    tracker.rollAllInitiative();
    vi.spyOn(tracker as any, "rollD20").mockReturnValue(16);
    await tracker.addCreaturesFromEncounter("Reinforcements", [
      { name: "Wolf", count: 2 }, { name: "Poison Gas", count: 1, isTrap: true },
    ], true);
    const state = tracker.getState()!;
    expect(state.combatants.filter(entry => entry.name === "Wolf").map(entry => entry.display)).toEqual(["Wolf (Red)", "Wolf (Blue)"]);
    expect(state.combatants.find(entry => entry.trap)?.initiative).toBe(0);
  });

  it("reports superseded encounter startups without replacing the current combat", async () => {
    const { tracker } = createTracker();
    let finish!: (modifier: number) => void;
    vi.spyOn(tracker as any, "readDexModifier").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const loading = tracker.startFromEncounter("Slow", [{ name: "Goblin", count: 1, path: "Goblin.md" }], [], true, "Slow.md");
    expect(await tracker.startFromEncounter("Current", [], [], true, "Current.md")).toBe(true);
    finish(0);
    expect(await loading).toBe(false);
    expect(tracker.getState()!.encounterPath).toBe("Current.md");
  });

  it("keeps legacy colors reserved after linking and renaming resumed combatants", async () => {
    const { tracker, plugin } = createTracker();
    await tracker.startFromEncounter("Legacy", [{ name: "Goblin", count: 1, colors: ["Red"] }, { name: "Goblin", count: 1, colors: ["Green"] }], [], true);
    await tracker.saveCombat();
    for (const combatant of plugin.settings.combatStates.Legacy.combatants) {
      delete combatant.colorName;
      delete combatant.borderColor;
    }
    tracker.resumeCombat("Legacy");
    const first = tracker.getState()!.combatants[0]!;
    expect(tracker.linkCombatantToMap(first.id, "map", "red", "#ffcc00")).toBe(true);
    tracker.updateCombatant(first.id, { display: "Goblin Captain" });
    expect(tracker.getState()!.combatants[0]).toMatchObject({ display: "Goblin Captain", colorName: "Red", borderColor: "#ff0000" });
    await tracker.addCreaturesFromEncounter("Reinforcements", [{ name: "Goblin", count: 1 }], true);
    expect(tracker.getState()!.combatants.at(-1)?.display).toBe("Goblin (Blue)");
  });

  it("applies temp HP before reducing current HP", async () => {
    const { tracker } = createTracker();
    const [id] = await seedCombat(tracker, [{ name: "Goblin", count: 1, hp: 10, ac: 13, path: "[SRD]" }]);

    tracker.setTempHP(id!, 3);
    tracker.applyDamage(id!, 5);

    const c = tracker.getState()!.combatants[0]!;
    expect(c.tempHP).toBe(0);
    expect(c.currentHP).toBe(8);
  });

  it("continues notifying listeners and completes combat actions when a listener throws", async () => {
    const { tracker } = createTracker();
    const [id] = await seedCombat(tracker, [{ name: "Goblin", count: 1, hp: 10, ac: 13, path: "[SRD]" }]);
    const onError = vi.spyOn(console, "error").mockImplementation(() => {});
    const throwingListener = vi.fn(() => {
      throw new Error("broken subscriber");
    });
    const receivingListener = vi.fn();

    // onChange only registers listeners; observe the action emission itself.
    tracker.onChange(throwingListener);
    tracker.onChange(receivingListener);
    throwingListener.mockClear();
    receivingListener.mockClear();

    expect(() => tracker.applyDamage(id!, 3)).not.toThrow();

    expect(throwingListener).toHaveBeenCalledTimes(1);
    expect(receivingListener).toHaveBeenCalledWith(expect.objectContaining({
      combatants: [expect.objectContaining({ id, currentHP: 7 })],
    }));
    expect(tracker.getState()!.combatants[0]!.currentHP).toBe(7);
    expect(onError).toHaveBeenCalledWith("[CombatTracker] listener failed:", expect.any(Error));
  });

  it("adds two failed death saves on critical damage at 0 HP", async () => {
    const { tracker } = createTracker();
    const [id] = await seedCombat(tracker, [], [{ name: "Aelar", level: 3, hp: 18, ac: 15 }]);

    tracker.setHP(id!, 0);
    tracker.applyDamage(id!, 1, true);

    const c = tracker.getState()!.combatants[0]!;
    expect(c.deathSaves?.failures).toBe(2);
    expect(c.dead).not.toBe(true);
  });

  it("kills combatant after three death save failures", async () => {
    const { tracker } = createTracker();
    const [id] = await seedCombat(tracker, [], [{ name: "Miri", level: 4, hp: 24, ac: 16 }]);

    tracker.setHP(id!, 0);
    tracker.addDeathSaveFailure(id!);
    tracker.addDeathSaveFailure(id!);
    tracker.addDeathSaveFailure(id!);

    const c = tracker.getState()!.combatants[0]!;
    expect(c.dead).toBe(true);
    expect(c.statuses.some((s) => s.name === "Dead")).toBe(true);
    expect(c.statuses.some((s) => s.name === "Unconscious")).toBe(false);
  });

  it("natural 20 death save revives to 1 HP and clears death saves", async () => {
    const { tracker } = createTracker();
    const [id] = await seedCombat(tracker, [], [{ name: "Bram", level: 2, hp: 14, ac: 14 }]);

    tracker.setHP(id!, 0);
    vi.spyOn(tracker as any, "rollD20").mockReturnValue(20);

    const roll = tracker.rollDeathSave(id!);
    const c = tracker.getState()!.combatants[0]!;

    expect(roll).toBe(20);
    expect(c.currentHP).toBe(1);
    expect(c.deathSaves).toBeUndefined();
    expect(c.statuses.some((s) => s.name === "Unconscious")).toBe(false);
  });

  it("skips disabled combatants and increments round on wrap", async () => {
    const { tracker } = createTracker();
    const ids = await seedCombat(tracker, [
      { name: "A", count: 1, hp: 10, ac: 10, path: "[SRD]" },
      { name: "B", count: 1, hp: 10, ac: 10, path: "[SRD]" },
      { name: "C", count: 1, hp: 10, ac: 10, path: "[SRD]" },
    ]);

    tracker.setInitiative(ids[0]!, 20);
    tracker.setInitiative(ids[1]!, 15);
    tracker.setInitiative(ids[2]!, 10);

    (tracker as any).state.started = true;
    (tracker as any).state.round = 1;
    (tracker as any).state.turnIndex = 0;

    tracker.toggleEnabled(ids[1]!); // disable middle combatant

    tracker.nextTurn();
    let state = tracker.getState()!;
    expect(state.turnIndex).toBe(2);
    expect(state.round).toBe(1);

    tracker.nextTurn();
    state = tracker.getState()!;
    expect(state.turnIndex).toBe(0);
    expect(state.round).toBe(2);
  });

  it("skips defeated hostile combatants but keeps downed PCs in turn order", async () => {
    const { tracker } = createTracker();
    await seedCombat(
      tracker,
      [
        { name: "Goblin", count: 1, hp: 10, ac: 13, path: "[SRD]" },
        { name: "Orc", count: 1, hp: 12, ac: 13, path: "[SRD]" },
      ],
      [{ name: "Aelar", level: 3, hp: 18, ac: 15 }],
    );

    const idByName = (name: string) => tracker.getState()!.combatants.find((c) => c.name === name)!.id;
    const goblinId = idByName("Goblin");
    const orcId = idByName("Orc");
    const pcId = idByName("Aelar");

    tracker.setInitiative(goblinId, 20);
    tracker.setInitiative(orcId, 15);
    tracker.setInitiative(pcId, 10);

    (tracker as any).state.started = true;
    (tracker as any).state.round = 1;
    (tracker as any).state.turnIndex = 0;

    tracker.setHP(orcId, 0);
    tracker.setHP(pcId, 0);

    tracker.nextTurn();
    const state = tracker.getState()!;
    expect(state.combatants[state.turnIndex]?.name).toBe("Aelar");
    expect(state.round).toBe(1);
  });

  it("keeps trap initiative counts fixed when rolling initiative", async () => {
    const { tracker } = createTracker();
    await seedCombat(tracker, [
      {
        name: "Grinding Hallway",
        count: 1,
        hp: 1,
        ac: 15,
        isTrap: true,
        initiativeCounts: [20, 10],
        fixedInitiative: true,
      },
      { name: "Goblin", count: 1, hp: 10, ac: 13, path: "[SRD]" },
    ]);

    vi.spyOn(tracker as any, "rollD20").mockReturnValue(3);
    tracker.rollAllInitiative();

    const state = tracker.getState()!;
    const traps = state.combatants.filter((c) => c.trap);
    const goblin = state.combatants.find((c) => c.name === "Goblin")!;

    expect(traps.map((c) => c.initiative)).toEqual([20, 10]);
    expect(traps.every((c) => c.fixedInitiative)).toBe(true);
    expect(goblin.initiative).toBe(3);
  });

  it("swaps combatants only within the same initiative count", async () => {
    const { tracker } = createTracker();
    const ids = await seedCombat(tracker, [
      { name: "A", count: 1, hp: 10, ac: 10, path: "[SRD]" },
      { name: "B", count: 1, hp: 10, ac: 10, path: "[SRD]" },
      { name: "C", count: 1, hp: 10, ac: 10, path: "[SRD]" },
    ]);

    tracker.setInitiative(ids[0]!, 15);
    tracker.setInitiative(ids[1]!, 15);
    tracker.setInitiative(ids[2]!, 10);

    expect(tracker.swapCombatantsWithSameInitiative(ids[0]!, ids[1]!)).toBe(true);
    expect(tracker.getState()!.combatants.map((c) => c.name)).toEqual(["B", "A", "C"]);

    expect(tracker.swapCombatantsWithSameInitiative(ids[0]!, ids[2]!)).toBe(false);
    expect(tracker.getState()!.combatants.map((c) => c.name)).toEqual(["B", "A", "C"]);
  });

  it("adds another encounter's creatures to active combat in one call", async () => {
    const { tracker } = createTracker();
    await seedCombat(tracker, [{ name: "Goblin", count: 1, hp: 10, ac: 13, path: "[SRD]" }]);
    tracker.rollAllInitiative();

    vi.spyOn(tracker as any, "rollD20").mockReturnValue(12);
    const added = await tracker.addCreaturesFromEncounter("Reinforcements", [
      { name: "Wolf", count: 2, hp: 11, ac: 13, path: "[SRD]" },
    ], true);

    const state = tracker.getState()!;
    expect(added).toBe(2);
    expect(state.combatants.filter((c) => c.name === "Wolf")).toHaveLength(2);
    expect(state.combatants.filter((c) => c.name === "Wolf").map((c) => c.initiative)).toEqual([12, 12]);
  });

  it("undoes the latest damage and removes its encounter summary event", async () => {
    const { tracker } = createTracker();
    const [id] = await seedCombat(tracker, [{ name: "Goblin", count: 1, hp: 10, ac: 13, path: "[SRD]" }]);
    tracker.rollAllInitiative();

    const eventsBeforeDamage = tracker.getState()!.runStats?.events.length ?? 0;
    tracker.applyDamage(id!, 5);

    expect(tracker.getState()!.combatants[0]!.currentHP).toBe(5);
    expect(tracker.getRecentActions()[0]?.label).toContain("damage");

    expect(tracker.undoLastAction()).toBe(true);

    const state = tracker.getState()!;
    expect(state.combatants[0]!.currentHP).toBe(10);
    expect(state.runStats?.events.length ?? 0).toBe(eventsBeforeDamage);
  });

  it("undoes a turn advance including status duration ticks", async () => {
    const { tracker } = createTracker();
    const ids = await seedCombat(tracker, [
      { name: "A", count: 1, hp: 10, ac: 10, path: "[SRD]" },
      { name: "B", count: 1, hp: 10, ac: 10, path: "[SRD]" },
    ]);

    tracker.setInitiative(ids[0]!, 20);
    tracker.setInitiative(ids[1]!, 10);
    (tracker as any).state.started = true;
    (tracker as any).state.round = 1;
    (tracker as any).state.turnIndex = 0;
    tracker.addStatus(ids[0]!, { name: "Bless", duration: 1 });

    tracker.nextTurn();
    expect(tracker.getState()!.turnIndex).toBe(1);
    expect(tracker.getState()!.combatants[0]!.statuses).toEqual([]);

    expect(tracker.undoLastAction()).toBe(true);

    const state = tracker.getState()!;
    expect(state.turnIndex).toBe(0);
    expect(state.round).toBe(1);
    expect(state.combatants[0]!.statuses).toMatchObject([{ name: "Bless", duration: 1 }]);
  });

  describe("syncing PC HP to notes", () => {
    it.each([
      ["LF", "\n", ""],
      ["CRLF with BOM", "\r\n", "\uFEFF"],
    ])("updates blank HP and temporary HP in a %s note without consuming adjacent properties", async (_label, eol, bom) => {
      const body = ["", "# Aelar", "", "---", "hp: authored body text", "thp: more text", "Trailing spaces  ", ""];
      const fields = ["--- ", "type: player", "hp:", "hp_max: 18", "thp:", "custom:", "  hp: 44", "  thp: 21", "---\t"];
      const { tracker, id, note } = await seedLinkedPc(bom + [...fields, ...body].join(eol));
      tracker.setHP(id, 0);
      tracker.setTempHP(id, 4);

      expect(await tracker.syncSelectedPCsToNotes([id])).toEqual({ synced: 1, failed: 0 });
      fields[2] = "hp: 0";
      fields[4] = "thp: 4";
      expect(note.content).toBe(bom + [...fields, ...body].join(eol));
    });

    it.each([
      ["hp: 0  # current\nthp: null\nname: Aelar\n", "hp: 18  # current\nthp: 0\nname: Aelar\n"],
      ["hp: # current\nthp:   # temporary\nname: Aelar\n", "hp: 18 # current\nthp:   0 # temporary\nname: Aelar\n"],
      ["  type: player\n  custom: { hp: 44, thp: 21 }\n", "  hp: 18\n  thp: 0\n  type: player\n  custom: { hp: 44, thp: 21 }\n"],
      ["{ name: Aelar, 'hp': ~ }\n", "{thp: 0, name: Aelar, 'hp': 18 }\n"],
      ["{ hp, thp: }\n", "{ hp: 18, thp: 0}\n"],
      ["hp: > # current\n  8\nthp: ~\n", "hp: 18 # current\nthp: 0\n"],
    ])("writes only the top-level HP fields in %j", async (original, expected) => {
      const { tracker, id, note } = await seedLinkedPc(`---\n${original}---`);

      expect(await tracker.syncSelectedPCsToNotes([id])).toEqual({ synced: 1, failed: 0 });
      expect(note.content).toBe(`---\n${expected}---`);
    });

    it.each([
      ["without frontmatter", "# Aelar\n---\nhp: 9\n---\n"],
      ["without a closing delimiter", "---\nhp: 9\n---extra\n"],
      ["with malformed YAML", "---\nhp: [\nthp: 0\n---\n"],
      ["with duplicate HP entries", "---\nhp: 3\nhp: 8\n---\n"],
      ["with a sequence", "---\n- hp: 9\n- thp: 0\n---\n"],
      ["with a scalar instead of a mapping", "---\nAelar\n---\n"],
      ["with empty frontmatter", "---\n---\n"],
      ["with a map in HP", "---\nhp:\n  custom: note\nthp: 2\n---\n"],
      ["with an unresolved alias", "---\nhp: 3\ncustom: *missing\n---\n"],
      ["with HP used by an unrelated alias", "---\nhp: &first 3\ncustom: *first\n---\n"],
      ["with an alias pointing to an HP key", "---\ncustom: &field hp\n*field : 3\nthp: 2\n---\n"],
      ["with explicitly tagged HP", "---\nhp: !!str 3\nthp: 2\n---\n"],
      ["with a complex HP key", "---\n? [hp]\n: 3\nthp: 2\n---\n"],
    ])("rejects a note %s without writing", async (_label, original) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { tracker, id, note, write } = await seedLinkedPc(original);

      expect(await tracker.syncSelectedPCsToNotes([id])).toEqual({ synced: 0, failed: 1 });
      expect(write).not.toHaveBeenCalled();
      expect(note.content).toBe(original);
      expect(Notice).toHaveBeenLastCalledWith("Synced 0 PCs to notes (1 failed)");
    });

    it("uses the latest document when a note changes before the atomic update runs", async () => {
      const original = "---\nhp: 5\nname: Aelar\n---\n# Aelar\n";
      const { tracker, app, id, file, note, process, write } = await seedLinkedPc(original);
      process.mockImplementationOnce(async (_file, update) => {
        note.content = original.replace("name: Aelar", "name: Aelar\ncustom: new field") + "\nLatest body edit\n";
        const updated = update(note.content);
        write(updated);
        return updated;
      });

      expect(await tracker.syncSelectedPCsToNotes([id])).toEqual({ synced: 1, failed: 0 });
      expect(process).toHaveBeenCalledOnce();
      expect(process).toHaveBeenCalledWith(file, expect.any(Function));
      expect(app.vault.read).not.toHaveBeenCalled();
      expect(note.content).toBe("---\nthp: 0\nhp: 18\nname: Aelar\ncustom: new field\n---\n# Aelar\n\nLatest body edit\n");
    });

    it("reports a failed vault write as a failed sync", async () => {
      const original = "---\nhp: 5\nthp: 2\n---\n# Aelar\n";
      const { tracker, id, note, write } = await seedLinkedPc(original);
      const failure = new Error("write failed");
      const onError = vi.spyOn(console, "error").mockImplementation(() => {});
      write.mockImplementationOnce(() => { throw failure; });

      expect(await tracker.syncSelectedPCsToNotes([id])).toEqual({ synced: 0, failed: 1 });
      expect(note.content).toBe(original);
      expect(onError).toHaveBeenCalledWith('[CombatTracker] Failed to sync PC "Aelar" to note:', failure);
      expect(Notice).toHaveBeenLastCalledWith("Synced 0 PCs to notes (1 failed)");
    });
  });
});
