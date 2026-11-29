import { Platform, TFile, type App } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Combatant } from "../../src/combat/types";
import { addTokenContextMenuHeader } from "../../src/map/tokenContextMenu";

vi.mock("obsidian", async importOriginal => ({
  ...await importOriginal<typeof import("obsidian")>(),
  Platform: { isDesktopApp: true },
}));

type MenuOptions = Parameters<typeof addTokenContextMenuHeader>[2];

function note(path: string, frontmatter: Record<string, string>) {
  return {
    file: Object.assign(new TFile(), { path, extension: "md", basename: path.slice(path.lastIndexOf("/") + 1, -3) }),
    frontmatter,
  };
}

function combatant(overrides: Partial<Combatant> = {}): Combatant {
  return {
    id: "goblin-blue", name: "Goblin", display: "Goblin (Blue)", mapId: "gate", mapInstanceId: "placed-goblin",
    initiative: 12, modifier: 2, currentHP: 7, maxHP: 7, tempHP: 0, ac: 15, currentAC: 15,
    player: false, friendly: false, hidden: false, statuses: [], ...overrides,
  };
}

function fixture(notes: ReturnType<typeof note>[], options: Partial<MenuOptions> = {}) {
  const button = { disabled: false, addEventListener: vi.fn() };
  const createEl = vi.fn(() => button);
  const menu = { createDiv: vi.fn(() => ({ createEl })), remove: vi.fn() };
  const openFile = vi.fn(async () => {});
  const detach = vi.fn();
  const getLeaf = vi.fn(() => ({ openFile, detach }));
  const getAbstractFileByPath = vi.fn((path: string) => notes.find(note => note.file.path === path)?.file ?? null);
  const getMarkdownFiles = vi.fn(() => notes.map(note => note.file));
  const app = {
    vault: { getAbstractFileByPath, getMarkdownFiles },
    metadataCache: { getFileCache: (file: TFile) => notes.find(note => note.file === file) },
    workspace: { getLeaf },
  };

  addTokenContextMenuHeader(menu as unknown as HTMLElement, app as unknown as App, {
    name: "Goblin", marker: { id: "placed-goblin", markerId: "goblin-token", borderColor: "#3399ff" },
    markerType: "creature", isGroup: false, mapId: "gate", combat: null, ...options,
  });
  const click = async () => {
    const listener = button.addEventListener.mock.calls.find(([event]) => event === "click")?.[1];
    await listener?.();
  };
  return { menu, button, createEl, click, openFile, getLeaf, getAbstractFileByPath, getMarkdownFiles, detach };
}

describe("map token context menu", () => {
  beforeEach(() => { Platform.isDesktopApp = true; });

  it("starts with the placed combatant's display name and opens its exact note in a new window", async () => {
    const sharedToken = note("Campaign A/Goblin.md", { type: "creature", token_id: "goblin-token" });
    const linked = note("Campaign B/Goblin.md", { type: "creature", token_id: "goblin-token" });
    const differentInstance = combatant({ id: "goblin-red", display: "Goblin (Red)", mapInstanceId: "other-goblin", notePath: sharedToken.file.path });
    const f = fixture([sharedToken, linked], {
      combat: { mapId: "gate", combatants: [differentInstance, combatant({ notePath: linked.file.path })] },
    });

    expect(f.menu.createDiv).toHaveBeenNthCalledWith(1, { cls: "dnd-map-context-menu-header", text: "Goblin (Blue)" });
    expect(f.createEl).toHaveBeenCalledWith("button", { text: "Open Note in New Window", attr: { type: "button" } });
    expect(f.button.disabled).toBe(false);
    expect(f.getMarkdownFiles).not.toHaveBeenCalled();
    expect(f.getLeaf).not.toHaveBeenCalled();
    await f.click();
    expect(f.menu.remove).toHaveBeenCalledOnce();
    expect(f.getLeaf).toHaveBeenCalledExactlyOnceWith("window");
    expect(f.openFile).toHaveBeenCalledExactlyOnceWith(linked.file, { active: true });
  });

  it.each([
    { type: "npc", markerType: "npc" },
    { type: "player", markerType: "player" },
    { type: "pc", markerType: "player" },
    { type: "humanoid", plugin_type: "creature", markerType: "creature" },
  ] as const)("finds a $type note through its unique token ID before combat", async ({ markerType, ...fields }) => {
    const unrelated = note("Elsewhere/Goblin.md", { type: fields.type, token_id: "other-token" });
    const linked = note("Keep/Renamed.md", { ...fields, token_id: "goblin-token" });
    const f = fixture([unrelated, linked], { markerType });

    expect(f.menu.createDiv).toHaveBeenNthCalledWith(1, { cls: "dnd-map-context-menu-header", text: "Goblin (Blue)" });
    await f.click();
    expect(f.openFile).toHaveBeenCalledExactlyOnceWith(linked.file, { active: true });
  });

  it("uses a new tab on mobile", async () => {
    Platform.isDesktopApp = false;
    const linked = note("Goblin.md", { type: "creature", token_id: "goblin-token" });
    const f = fixture([linked]);

    expect(f.createEl).toHaveBeenCalledWith("button", { text: "Open Note in New Tab", attr: { type: "button" } });
    await f.click();
    expect(f.getLeaf).toHaveBeenCalledExactlyOnceWith("tab");
    expect(f.openFile).toHaveBeenCalledExactlyOnceWith(linked.file, { active: true });
  });

  it.each(["other map", "other instance", "other linked encounter", "stale token encounter", "stale token combatant"])(
    "ignores an active combat path with %s", async scenario => {
      const stale = note("Elsewhere/Goblin.md", { type: "creature" });
      const linked = note("Keep/Goblin.md", { type: "creature", token_id: "goblin-token" });
      const combat = { mapId: "gate", encounterPath: "Encounter.md", combatants: [combatant({ notePath: stale.file.path })] };
      const marker: MenuOptions["marker"] = { id: "placed-goblin", markerId: "goblin-token", borderColor: "#3399ff" };
      const options: Partial<MenuOptions> = { combat, marker };
      if (scenario === "other map") combat.mapId = "different-gate";
      if (scenario === "other instance") combat.combatants[0]!.mapInstanceId = "different-instance";
      if (scenario === "other linked encounter") options.linkedEncounter = "Different Encounter.md";
      if (scenario === "stale token encounter") marker.combatEncounterPath = "Stale Encounter.md";
      if (scenario === "stale token combatant") marker.combatantId = "different-combatant";
      const f = fixture([stale, linked], options);

      await f.click();
      expect(f.getAbstractFileByPath).not.toHaveBeenCalled();
      expect(f.openFile).toHaveBeenCalledExactlyOnceWith(linked.file, { active: true });
    },
  );

  it("uses the combatant's source note when its placed token is an alternate", async () => {
    const linked = note("Keep/Goblin.md", { type: "creature", token_id: "source-token" });
    const f = fixture([linked], { combat: { combatants: [combatant({ notePath: linked.file.path, tokenId: "source-token" })] } });

    await f.click();
    expect(f.openFile).toHaveBeenCalledExactlyOnceWith(linked.file, { active: true });
  });

  it("opens the persisted note for a generated token after combat ends", async () => {
    const linked = note("Keep/Goblin.md", { type: "creature" });
    const unrelated = note("Elsewhere/Goblin.md", { type: "creature" });
    const f = fixture([linked, unrelated], { combatNotePath: linked.file.path });

    await f.click();
    expect(f.openFile).toHaveBeenCalledExactlyOnceWith(linked.file, { active: true });
    expect(f.getMarkdownFiles).not.toHaveBeenCalled();
  });

  it("checks the stored note path against the marker before falling back to the token ID", async () => {
    const stale = note("Elsewhere/Goblin.md", { type: "creature", token_id: "different-token" });
    const linked = note("Keep/Goblin.md", { type: "creature", token_id: "goblin-token" });
    const f = fixture([stale, linked], { combatNotePath: stale.file.path });

    await f.click();
    expect(f.openFile).toHaveBeenCalledExactlyOnceWith(linked.file, { active: true });
  });

  it.each([{ type: "scene" }, { type: "creature", token_id: "different-token" }])(
    "rejects an exact combat path with incompatible note fields %j", async fields => {
      const incompatible = note("Keep/Goblin.md", fields);
      const f = fixture([incompatible], { combat: { combatants: [combatant({ notePath: incompatible.file.path })] } });

      expect(f.button.disabled).toBe(true);
      await f.click();
      expect(f.getLeaf).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])("disables the note action when resolution is ambiguous (%s) or missing", async ambiguous => {
    const unrelated = note("Elsewhere/Goblin.md", { type: "creature", token_id: "other-token" });
    const notes = ambiguous
      ? [note("Campaign A/Goblin.md", { type: "creature", token_id: "goblin-token" }),
        note("Campaign B/Goblin.md", { type: "npc", token_id: "goblin-token" })]
      : [unrelated];
    const f = fixture(notes);

    expect(f.button.disabled).toBe(true);
    expect(f.createEl).toHaveBeenCalledWith("button", {
      text: "Open Note in New Window",
      attr: { type: "button", title: ambiguous ? "Several character notes share this token" : "No linked character note found" },
    });
    await f.click();
    expect(f.getLeaf).not.toHaveBeenCalled();
  });

  it.each([
    { name: "Goblin + Guard", isGroup: true },
    { name: "Locked Chest", markerType: "poi" },
  ] as const)("shows $name as a static heading without a note action", ({ name, ...options }) => {
    const f = fixture([], { name, ...options });
    expect(f.menu.createDiv).toHaveBeenCalledExactlyOnceWith({ cls: "dnd-map-context-menu-header", text: name });
    expect(f.createEl).not.toHaveBeenCalled();
    expect(f.getMarkdownFiles).not.toHaveBeenCalled();
  });

  it("closes an empty popout when opening the note fails", async () => {
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const linked = note("Goblin.md", { type: "creature", token_id: "goblin-token" });
      const f = fixture([linked]);
      f.openFile.mockRejectedValue(new Error("File deleted"));
      await f.click();
      expect(f.detach).toHaveBeenCalledOnce();
    } finally {
      diagnostic.mockRestore();
    }
  });
});
