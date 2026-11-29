import { describe, expect, it } from "vitest";
import { allocateCombatantIdentity, COMBATANT_COLORS, getCombatantBorderColor } from "../../src/combat/combatantColors";

describe("combat instance colors", () => {
  it("continues legacy colors for incremental single additions without relabeling existing entries", () => {
    const existing = [{ name: "Goblin", display: "Goblin Red" }, { name: "Goblin", display: "Goblin (Green)" }];
    expect(allocateCombatantIdentity("Goblin", existing, false)).toEqual({ display: "Goblin (Blue)", colorName: "Blue", borderColor: "#3399ff" });
    expect(existing.map(entry => entry.display)).toEqual(["Goblin Red", "Goblin (Green)"]);
  });

  it("retains intentional numeric mode and reserves legacy numeric labels", () => {
    const existing = [{ name: "Goblin", display: "Goblin" }, { name: "Goblin", display: "Goblin 1" }];
    expect(allocateCombatantIdentity("Goblin", existing, false)).toEqual({ display: "Goblin 2" });
  });

  it("recognizes case-insensitive names, gray aliases and explicit instance colors", () => {
    expect(getCombatantBorderColor("Goblin (Grey)")).toBe("#808080");
    expect(getCombatantBorderColor({ display: "A renamed goblin", borderColor: "#3399FF" })).toBe("#3399ff");
    const existing = [{ name: "GOBLIN", display: "The Captain", borderColor: "#ff0000" }];
    expect(allocateCombatantIdentity("Goblin", existing, true).colorName).toBe("Blue");
  });

  it("honors an authored preferred color until that color is occupied", () => {
    const first = allocateCombatantIdentity("Goblin", [], false, false, "Green");
    expect(first.colorName).toBe("Green");
    expect(allocateCombatantIdentity("Goblin", [{ name: "Goblin", ...first }], false, false, "Green").colorName).toBe("Red");
  });

  it("keeps colors and labels unique beyond the named palette and resolves them after reload", () => {
    const entries: Array<{ name: string; display: string; colorName?: string; borderColor?: string }> = [];
    for (let index = 0; index < COMBATANT_COLORS.length + 30; index++) {
      entries.push({ name: "Goblin", ...allocateCombatantIdentity("Goblin", entries, true, true) });
    }
    expect(new Set(entries.map(entry => entry.display)).size).toBe(entries.length);
    expect(new Set(entries.map(getCombatantBorderColor)).size).toBe(entries.length);
    const reloaded = entries.map(entry => ({ name: entry.name, display: entry.display }));
    expect(reloaded.map(getCombatantBorderColor)).toEqual(entries.map(getCombatantBorderColor));
  });
});
