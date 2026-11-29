import { Notice, TFile } from "obsidian";
import type DndCampaignHubPlugin from "../main";
import type { Combatant, CombatState } from "../combat/types";
import { getCombatantBorderColor } from "../combat/combatantColors";
import type { MarkerDefinition, MarkerReference } from "../marker/MarkerTypes";
import { ConfirmModal } from "../utils/ConfirmModal";
import { parseYamlFrontmatter } from "../utils/YamlFrontmatter";
import { resolveMemberHealth } from "../party/PartyManager";
import type { MapHandle } from "./MapController";

export type TokenInitiativeOutcome = "added" | "linked" | "declined" | "ignored" | "stale";
export type ConfirmTokenInitiative = (name: string, encounterName: string, linksMap: boolean) => Promise<boolean>;

/** Only explicit DM placement calls enter this bridge; loading/history/import never prompt. */
export class MapInitiativeBridge {
  private queue: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, Promise<TokenInitiativeOutcome>>();

  constructor(
    private plugin: DndCampaignHubPlugin,
    private getHandle: () => MapHandle | null,
    private confirm: ConfirmTokenInitiative = (name, encounter, linksMap) => new Promise(resolve => {
      new ConfirmModal(plugin.app, "Add token to Initiative Tracker?",
        `Add ${name} to "${encounter}"?${linksMap ? "\nThis also links this battle map to the active encounter." : ""}`,
        resolve).open();
    }),
  ) {}

  tokenPlaced(instanceId: string): Promise<TokenInitiativeOutcome> {
    const handle = this.getHandle();
    const state = this.plugin.combatTracker.getState();
    if (!handle || !state || !this.matchesEncounter(handle, state)) return Promise.resolve("ignored");
    const key = `${handle.mapId}:${instanceId}`;
    const previous = this.pending.get(key);
    if (previous) return previous;
    const identity = this.plugin.combatTracker.getCombatIdentity();
    const marker = this.marker(handle, instanceId);
    if (!marker) return Promise.resolve("ignored");
    const definition = this.plugin.markerLibrary.getMarker(marker.markerId);
    if (!definition || !["creature", "npc", "player"].includes(definition.type)) return Promise.resolve("ignored");
    const work = this.queue.then(() => this.process(handle, marker, definition, identity));
    this.queue = work.catch(() => {});
    this.pending.set(key, work);
    void work.finally(() => { if (this.pending.get(key) === work) this.pending.delete(key); }).catch(() => {});
    return work;
  }

  private marker(handle: MapHandle, id: string): MarkerReference | undefined {
    return (handle.config.markers as MarkerReference[] | undefined)?.find(marker => marker.id === id);
  }

  private matchesEncounter(handle: MapHandle, state: CombatState): boolean {
    if (handle.config.type && handle.config.type !== "battlemap") return false;
    if (state.mapId && state.mapId !== handle.mapId) return false;
    return !handle.config.linkedEncounter || handle.config.linkedEncounter === state.encounterPath;
  }

  private current(handle: MapHandle, marker: MarkerReference, identity: number): CombatState | null {
    if (this.getHandle() !== handle || handle.el.isConnected === false
      || this.plugin.combatTracker.getCombatIdentity() !== identity
      || this.marker(handle, marker.id) !== marker) return null;
    const state = this.plugin.combatTracker.getState();
    return state && this.matchesEncounter(handle, state) ? state : null;
  }

  private linkedCombatant(state: CombatState, handle: MapHandle, marker: MarkerReference): Combatant | undefined {
    return state.combatants.find(combatant => combatant.mapId === handle.mapId && combatant.mapInstanceId === marker.id);
  }

  private async process(handle: MapHandle, marker: MarkerReference, definition: MarkerDefinition, identity: number): Promise<TokenInitiativeOutcome> {
    let state = this.current(handle, marker, identity);
    if (!state) return "stale";
    if (this.linkedCombatant(state, handle, marker)) return "ignored";
    const initialLink = handle.config.linkedEncounter;
    const initialMapId = state.mapId;
    if (!(await this.confirm(definition.name, state.encounterName, !handle.config.linkedEncounter && state.mapId !== handle.mapId))) return "declined";
    state = this.current(handle, marker, identity);
    if (!state || state.mapId !== initialMapId || handle.config.linkedEncounter !== initialLink) return "stale";
    try {
      const candidate = await this.buildCombatant(definition);
      state = this.current(handle, marker, identity);
      if (!state || state.mapId !== initialMapId || handle.config.linkedEncounter !== initialLink) return "stale";
      if (this.linkedCombatant(state, handle, marker)) return "ignored";
      candidate.hidden = marker.layer === "DM";
      candidate.initiative = state.started && (!candidate.player || this.plugin.partyManager.rollPlayerInitiatives === 1)
        ? Math.floor(Math.random() * 20) + 1 + candidate.modifier : 0;

      // A PC is one character: attach its existing tracker row rather than duplicate it.
      const existingPlayers = candidate.player ? state.combatants.filter(combatant => combatant.player
        && (combatant.tokenId === definition.id || (!!candidate.notePath && combatant.notePath === candidate.notePath))) : [];
      if (existingPlayers.length > 1) throw new Error("More than one matching player is in the tracker; link the intended participant from the tracker.");
      let combatant = existingPlayers[0];
      if (combatant?.mapInstanceId) {
        const existingTokenId = combatant.mapInstanceId;
        const markers = handle.config.markers as Array<MarkerReference & { tokenGroup?: { members?: MarkerReference[] } }>;
        if (combatant.mapId !== handle.mapId || markers.some(token => token.id === existingTokenId
          || token.tokenGroup?.members?.some(member => member.id === existingTokenId))) return "ignored";
      }
      handle.saveToHistory();
      if (!combatant) {
        combatant = this.plugin.combatTracker.addCombatant({ ...candidate, mapId: handle.mapId, mapInstanceId: marker.id },
          { forceColor: !candidate.player }) ?? undefined;
        if (!combatant) return "stale";
      } else if (!this.plugin.combatTracker.linkCombatantToMap(combatant.id, handle.mapId, marker.id)) return "stale";
      if (state.encounterPath) handle.config.linkedEncounter = state.encounterPath;
      marker.combatantId = combatant.id;
      marker.combatEncounterPath = state.encounterPath;
      const border = getCombatantBorderColor(combatant);
      if (border) marker.borderColor = border;
      handle.redrawAnnotations();
      handle.syncPlayerView();
      handle.save();
      void this.plugin.combatTracker.saveCombat().catch(error => {
        console.error("[MapInitiative] Could not persist combat", error);
        new Notice("Token added to initiative; saving combat failed. Save the tracker again.");
      });
      return existingPlayers.length ? "linked" : "added";
    } catch (error) {
      console.error("[MapInitiative] Could not add placed token", error);
      new Notice(`Token remains on the map. Could not add it to initiative: ${error instanceof Error ? error.message : String(error)}`);
      return "ignored";
    }
  }

  private async buildCombatant(definition: MarkerDefinition): Promise<Combatant> {
    const isCombatNote = (fields: Record<string, unknown>) =>
      ["creature", "npc", "player", "pc"].some(type => type === (fields.plugin_type ?? fields.type));
    const notes = this.plugin.app.vault.getMarkdownFiles().filter(file => {
      const fields = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
      return fields?.token_id === definition.id && isCombatNote(fields);
    });
    if (notes.length > 1) throw new Error("Several notes use this token. Give the intended character a unique token before adding it to initiative.");
    const explicitSource = definition.combatNotePath
      ? this.plugin.app.vault.getAbstractFileByPath(definition.combatNotePath) : null;
    const file = notes[0] ?? (explicitSource instanceof TFile ? explicitSource : undefined);
    let fields: Record<string, unknown> = {};
    if (file) {
      const parsed = parseYamlFrontmatter(await this.plugin.app.vault.read(file));
      fields = parsed.frontmatter;
      if (!parsed.hasFrontmatter || !isCombatNote(fields)) throw new Error("The linked token note must be a creature, NPC, or player note.");
      if (fields.token_id !== definition.id && (fields.token_id || file.path !== definition.combatNotePath)) {
        throw new Error("The linked note's token changed. Place the token again to retry.");
      }
    }
    let fallback: { hp: number; ac: number; cr?: string } | undefined;
    if (!file) {
      const matches = (await this.plugin.encounterBuilder.getStatblocksPluginCreatures())
        .filter(creature => creature.name.toLowerCase() === definition.name.toLowerCase());
      if (matches.length === 1) fallback = matches[0];
    }
    const number = (value: unknown, defaultValue: number) => {
      const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
      return Number.isFinite(parsed) ? parsed : defaultValue;
    };
    const health = resolveMemberHealth(fields, fallback?.hp ?? 1);
    const dex = Array.isArray(fields.stats) ? number(fields.stats[1], 10) : 10;
    const modifier = number(fields.init_bonus, Math.floor((dex - 10) / 2));
    const player = definition.type === "player";
    const ac = number(fields.ac, fallback?.ac ?? 10);
    return {
      id: `map-combatant-${crypto.randomUUID()}`, name: typeof fields.name === "string" ? fields.name : definition.name,
      display: typeof fields.name === "string" ? fields.name : definition.name,
      initiative: 0, modifier, currentHP: health.hp, maxHP: health.maxHp, tempHP: health.thp,
      ac, currentAC: ac, player, friendly: definition.type === "npc", hidden: false,
      enabled: fields.enabled !== false, tokenId: definition.id, notePath: file?.path,
      statuses: [], level: typeof fields.level === "number" ? fields.level : undefined,
      cr: fields.cr !== undefined ? String(fields.cr) : fallback?.cr,
    };
  }
}
