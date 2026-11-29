import { Notice, Platform, TFile, type App, type WorkspaceLeaf } from "obsidian";
import { COMBATANT_COLORS, getCombatantBorderColor } from "../combat/combatantColors";
import type { Combatant, CombatState } from "../combat/types";
import type { MarkerReference, MarkerType } from "../marker/MarkerTypes";

interface TokenMenuOptions {
  name: string;
  marker: Partial<Pick<MarkerReference, "id" | "markerId" | "borderColor" | "combatantId" | "combatEncounterPath">>;
  markerType?: MarkerType;
  combatNotePath?: string;
  isGroup: boolean;
  mapId?: string;
  linkedEncounter?: string;
  combat: Pick<CombatState, "mapId" | "encounterPath" | "combatants"> | null;
}

const characterTypes = ["npc", "creature", "player", "pc"];

function findLinkedCombatant({ marker, mapId, linkedEncounter, combat }: TokenMenuOptions): Combatant | undefined {
  if (!mapId || !marker.id || !combat
    || (combat.mapId && combat.mapId !== mapId)
    || (linkedEncounter && linkedEncounter !== combat.encounterPath)
    || (marker.combatEncounterPath && marker.combatEncounterPath !== combat.encounterPath)) return undefined;

  const matches = combat.combatants.filter(combatant => !combatant.trap
    && combatant.mapId === mapId && combatant.mapInstanceId === marker.id
    && (!marker.combatantId || marker.combatantId === combatant.id));
  return matches.length === 1 ? matches[0] : undefined;
}

function findCharacterNote(app: App, { marker: { markerId }, combatNotePath }: TokenMenuOptions, combatant?: Combatant): { file?: TFile; unavailable?: string } {
  const characterFields = (file: TFile) => {
    const fields = app.metadataCache.getFileCache(file)?.frontmatter;
    return fields && characterTypes.includes(fields.plugin_type ?? fields.type) ? fields : undefined;
  };
  const linkedNote = (path?: string, sourceTokenId?: string) => {
    if (!path) return undefined;
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.extension !== "md") return undefined;
    const fields = characterFields(file);
    if (fields && (!fields.token_id || fields.token_id === markerId || fields.token_id === sourceTokenId)) return file;
    return undefined;
  };
  const explicitNote = linkedNote(combatant?.notePath, combatant?.tokenId) ?? linkedNote(combatNotePath);
  if (explicitNote) return { file: explicitNote };
  if (markerId) {
    const matches = app.vault.getMarkdownFiles().filter(file => characterFields(file)?.token_id === markerId);
    if (matches.length > 1) return { unavailable: "Several character notes share this token" };
    if (matches[0]) return { file: matches[0] };
  }
  return { unavailable: "No linked character note found" };
}

export function addTokenContextMenuHeader(menu: HTMLElement, app: App, options: TokenMenuOptions): void {
  const { isGroup, marker, markerType, name } = options;
  const combatant = isGroup ? undefined : findLinkedCombatant(options);
  const hasCharacterToken = !isGroup && (markerType ? characterTypes.includes(markerType) : !!marker.markerId || !!combatant);
  let title = combatant?.display?.trim() || name;
  const border = hasCharacterToken && getCombatantBorderColor({ borderColor: marker.borderColor });
  if (border) {
    const color = COMBATANT_COLORS.find(entry => entry.hex === border)?.name ?? border;
    const hasColor = title.toLowerCase().endsWith(` (${color.toLowerCase()})`)
      || (combatant && title !== combatant.name && getCombatantBorderColor(title));
    if (!hasColor) title = `${title} (${color})`;
  }
  menu.createDiv({ cls: "dnd-map-context-menu-header", text: title });
  if (!hasCharacterToken) return;

  const destination = Platform.isDesktopApp ? "window" : "tab";
  const { file, unavailable } = findCharacterNote(app, options, combatant);
  const row = menu.createDiv({ cls: "dnd-map-context-aoe-row" });
  const button = row.createEl("button", {
    text: destination === "window" ? "Open Note in New Window" : "Open Note in New Tab",
    attr: { type: "button", ...(unavailable ? { title: unavailable } : {}) },
  });
  button.disabled = !file;
  if (!file) return;

  button.addEventListener("click", async () => {
    menu.remove();
    let leaf: WorkspaceLeaf | undefined;
    try {
      leaf = app.workspace.getLeaf(destination);
      await leaf.openFile(file, { active: true });
    } catch (error) {
      leaf?.detach();
      console.error("[DnD-Map] Could not open the token note", error);
      new Notice(`Could not open ${file.basename} in a new ${destination}`);
    }
  });
}
