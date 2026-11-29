import type { Combatant } from "../combat/types";
import { getCombatantBorderColor } from "../combat/combatantColors";

/** Only candidates already eligible for the caller's view should be supplied. */
export interface CombatMapToken {
  id: string;
  markerId?: string;
  borderColor?: string;
  combatantId?: string;
  combatEncounterPath?: string;
  tokenGroup?: { members?: CombatMapToken[] };
}

/** Resolve exact instance links before falling back to unambiguous legacy tokens. */
export function findCombatantMapToken<T extends CombatMapToken>(
  combatant: Combatant,
  mapId: string,
  markers: readonly T[],
  getMarker: (id: string) => { name: string } | undefined,
  encounterPath?: string,
  noteTokenId?: string,
): T | undefined {
  if (combatant.mapId && combatant.mapId !== mapId) return undefined;
  const entries: Array<{ token: CombatMapToken; visible: T }> = [];
  for (const marker of markers) {
    entries.push({ token: marker, visible: marker });
    for (const member of marker.tokenGroup?.members ?? []) entries.push({ token: member, visible: marker });
  }
  const available = (token: CombatMapToken) => (!token.combatantId || token.combatantId === combatant.id)
    && (!token.combatEncounterPath || token.combatEncounterPath === encounterPath);
  const unique = (matches: typeof entries) => matches.length === 1 ? matches[0]!.visible : undefined;
  if (combatant.mapInstanceId) {
    return unique(entries.filter(({ token }) => token.id === combatant.mapInstanceId && available(token)));
  }
  const linked = entries.filter(({ token }) => token.combatantId === combatant.id && available(token));
  if (linked.length) return unique(linked);
  const color = getCombatantBorderColor(combatant)?.toLowerCase();
  const candidates = entries.filter(({ token }) => available(token)
    && (!color || token.borderColor?.toLowerCase() === color));
  const tokenId = combatant.tokenId ?? noteTokenId;
  if (tokenId) {
    const matches = candidates.filter(({ token }) => token.markerId === tokenId);
    return unique(matches);
  }
  const name = combatant.name.trim().toLowerCase();
  return unique(candidates.filter(({ token }) => token.markerId
    && getMarker(token.markerId)?.name.trim().toLowerCase() === name));
}
