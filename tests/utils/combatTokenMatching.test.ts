import { describe, expect, it } from "vitest";
import type { Combatant } from "../../src/combat/types";
import { findCombatantMapToken, type CombatMapToken } from "../../src/utils/combatTokenMatching";

const combatant = (overrides: Partial<Combatant> = {}) => ({
  id: "goblin-blue", name: "Goblin", display: "Goblin (Blue)", tokenId: "goblin",
  ...overrides,
}) as Combatant;
const getMarker = (id: string) => id === "goblin" ? { name: "Goblin" } : undefined;

describe("combat map token matching", () => {
  it("resolves the linked instance rather than the first shared marker definition", () => {
    const tokens = [
      { id: "red", markerId: "goblin", borderColor: "#ff0000" },
      { id: "blue", markerId: "goblin", borderColor: "#3399ff" },
    ];
    expect(findCombatantMapToken(combatant({ mapId: "map-a", mapInstanceId: "blue" }), "map-a", tokens, getMarker)).toBe(tokens[1]);
  });

  it("does not guess another token when its linked instance is missing or on another map", () => {
    const tokens = [{ id: "blue", markerId: "goblin", borderColor: "#3399ff" }];
    expect(findCombatantMapToken(combatant({ mapId: "map-a", mapInstanceId: "missing" }), "map-a", tokens, getMarker)).toBeUndefined();
    expect(findCombatantMapToken(combatant({ mapId: "map-b", mapInstanceId: "blue" }), "map-a", tokens, getMarker)).toBeUndefined();
  });

  it("uses color to distinguish legacy duplicates and refuses ambiguous matches", () => {
    const red = { id: "red", markerId: "goblin", borderColor: "#ff0000" };
    const blue = { id: "blue", markerId: "goblin", borderColor: "#3399ff" };
    expect(findCombatantMapToken(combatant(), "map-a", [red, blue], getMarker)).toBe(blue);
    expect(findCombatantMapToken(combatant({ display: "Goblin" }), "map-a", [red, blue], getMarker)).toBeUndefined();
  });

  it("returns the visible collapsed group for its linked member", () => {
    const group: CombatMapToken = { id: "group", tokenGroup: { members: [{ id: "blue", markerId: "goblin" }] } };
    expect(findCombatantMapToken(combatant({ mapId: "map-a", mapInstanceId: "blue" }), "map-a", [group], getMarker)).toBe(group);
  });

  it("preserves one-to-one links and encounter scope", () => {
    const other = { id: "blue", markerId: "goblin", borderColor: "#3399ff", combatantId: "another" };
    expect(findCombatantMapToken(combatant(), "map-a", [other], getMarker)).toBeUndefined();
    const linked = { ...other, combatantId: "goblin-blue", combatEncounterPath: "encounters/Other.md" };
    expect(findCombatantMapToken(combatant(), "map-a", [linked], getMarker, "encounters/Current.md")).toBeUndefined();
    expect(findCombatantMapToken(combatant(), "map-a", [linked], getMarker, "encounters/Other.md")).toBe(linked);
  });

  it("can use a note token id when legacy combatants lack one", () => {
    const token = { id: "blue", markerId: "goblin", borderColor: "#3399ff" };
    expect(findCombatantMapToken(combatant({ tokenId: undefined, name: "Renamed Goblin" }), "map-a", [token], getMarker, undefined, "goblin")).toBe(token);
  });

  it("rejects mismatched definitions and ambiguous exact instance IDs", () => {
    const wrong = { id: "wrong", markerId: "another-goblin", borderColor: "#3399ff" };
    expect(findCombatantMapToken(combatant(), "map-a", [wrong], () => ({ name: "Goblin" }))).toBeUndefined();
    const token = { id: "duplicate", markerId: "goblin" };
    expect(findCombatantMapToken(combatant({ mapId: "map-a", mapInstanceId: token.id }), "map-a", [token, { ...token }], getMarker)).toBeUndefined();
  });
});
