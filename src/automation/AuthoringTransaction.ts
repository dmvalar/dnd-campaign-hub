import { TFile, TFolder } from "obsidian";
import type DndCampaignHubPlugin from "../main";
import { parseYamlFrontmatter } from "../utils/YamlFrontmatter";
import { updateAuthoringFrontmatter } from "./frontmatter";
import type { AuthoringContext, AuthoringEffect } from "./types";
import { vaultPath, within } from "./validation";
import { changeDimLightZones, type DimLightBounds, type DimLightZone, type DimLightZoneChange } from "../map/dimLightZones";
import { loadMapAnnotations, replaceMapDimLightZones, replaceMapTokenLight } from "../map/MapPersistence";
import { changeTokenLight, findTokenInstance, storedTokenLight, writeTokenLight, type TokenLight, type TokenLightSettings, type TokenLightTarget } from "../map/tokenLight";

interface PlannedNote { path: string; before: string | null; after: string }
interface CreatedFolder { path: string; entry: TFolder; ctime?: number }
interface PlannedDimLightZones { before: DimLightZone[]; after: DimLightZone[]; bounds: DimLightBounds }

/** One serialized batch, with an overlay for references to preceding operations. */
export class AuthoringTransaction {
  private notes = new Map<string, PlannedNote>();
  private effects: AuthoringEffect[] = [];
  private effectKeys = new Set<string>();
  private folders = new Map<string, boolean>();
  private dimLightPlans = new Map<string, PlannedDimLightZones>();
  private tokenLightPlans = new Map<string, { before: TokenLight | undefined; after: TokenLight }>();
  readonly warnings: string[] = [];

  constructor(private plugin: DndCampaignHubPlugin, private campaignPath: string, private requestId: string, private canCommit = () => true) {}

  context(operationId: string): AuthoringContext {
    return {
      app: this.plugin.app, plugin: this.plugin, campaignPath: this.campaignPath,
      operationId, now: Date.now(), id: prefix => `${prefix}_${crypto.randomUUID()}`,
      readNote: path => this.readNote(path), exists: path => this.exists(path),
      listNotes: folder => this.listNotes(folder),
      stageNote: async (path, content) => {
        this.assertWritable(path);
        if (await this.exists(path)) throw new Error(`Destination already exists: ${path}`);
        const key = path.toLowerCase();
        if ([...this.notes.keys()].some(existing => existing.toLowerCase() === key)) throw new Error(`Conflicting note paths: ${path}`);
        this.validateNote(content, path);
        const after = updateAuthoringFrontmatter(content, fields => ({
          ...fields, dnd_hub_authoring: { request_id: this.requestId, operation_id: operationId },
        }));
        this.notes.set(path, { path, before: null, after });
      },
      stageFolder: async (path, exclusive = false) => {
        vaultPath(path);
        if (!within(path, this.campaignPath) || path.split("/").some(part => part.startsWith("."))) {
          throw new Error(`Folder destination is outside the visible campaign: ${path}`);
        }
        if (this.folders.has(path)) throw new Error(`Conflicting folder paths: ${path}`);
        await this.checkFolderPath(path, exclusive);
        this.folders.set(path, exclusive);
      },
      stageUpdate: async (path, transform) => {
        this.assertWritable(path);
        const previous = this.notes.get(path);
        const before = previous?.after ?? await this.readNote(path);
        const after = transform(before);
        this.validateNote(after, path);
        this.notes.set(path, { path, before: previous ? previous.before : before, after });
      },
      stageEffect: effect => this.stageEffect(effect),
      dimLightZones: (mapId, change) => this.planDimLightZones(mapId, change),
      tokenLights: (mapId, instanceId, changes) => this.planTokenLights(mapId, instanceId, changes),
      warn: message => this.warnings.push(`${operationId}: ${message}`),
    };
  }

  private stageEffect(effect: AuthoringEffect) {
    if (!effect.key || this.effectKeys.has(effect.key)) throw new Error(`Duplicate authoring effect: ${effect.key}`);
    this.effectKeys.add(effect.key);
    this.effects.push(effect);
  }

  private async planDimLightZones(mapId: string, change?: DimLightZoneChange): Promise<DimLightZone[]> {
    let plan = this.dimLightPlans.get(mapId);
    if (!plan) {
      const map = await loadMapAnnotations(this.plugin, mapId);
      if (!map.imageFile) throw new Error("The linked map has no saved annotation record. Save the map first.");
      const before: DimLightZone[] = map.dimLightZones ?? [];
      plan = { before, after: before, bounds: map.dimensions ?? {} };
      if (change) {
        const update = plan;
        let attempted = false;
        this.stageEffect({
          key: `map-dim-light-zones:${mapId}`,
          commit: () => replaceMapDimLightZones(this.plugin, mapId, update.before, update.after, () => { attempted = true; }),
          rollback: async () => {
            if (!attempted) return;
            const current = await loadMapAnnotations(this.plugin, mapId);
            if (JSON.stringify(current.dimLightZones) === JSON.stringify(update.before)) return;
            await replaceMapDimLightZones(this.plugin, mapId, update.after, update.before);
          },
        });
        this.dimLightPlans.set(mapId, plan);
      }
    }
    if (change) plan.after = changeDimLightZones(plan.after, change, plan.bounds);
    return structuredClone(plan.after);
  }

  getFiles() {
    return [...this.notes.values()].filter(note => note.before !== note.after)
      .map(note => ({ path: note.path, action: note.before === null ? "create" as const : "update" as const }));
  }

  private async planTokenLights(mapId: string, instanceId?: string, changes?: Partial<TokenLightSettings>): Promise<TokenLightTarget[]> {
    const map = await loadMapAnnotations(this.plugin, mapId);
    if (!map.imageFile) throw new Error("The linked map has no saved annotation record. Save the map first.");
    const markers: TokenLightTarget[] = map.markers ?? [];
    const selected = instanceId ? [findTokenInstance(markers, instanceId)] : markers;
    return selected.map(marker => {
      const key = `map-token-light:${mapId}:${marker.id}`;
      let plan = this.tokenLightPlans.get(key);
      if (changes) {
        const previous = storedTokenLight(marker);
        const after = changeTokenLight(plan?.after ?? previous, changes);
        if (plan) plan.after = after;
        else {
          const update = { before: previous, after };
          let attempted = false;
          this.stageEffect({
            key,
            commit: () => replaceMapTokenLight(this.plugin, mapId, marker.id, update.before, update.after, () => { attempted = true; }),
            rollback: async () => {
              if (!attempted) return;
              const current = await loadMapAnnotations(this.plugin, mapId);
              const token = findTokenInstance(current.markers ?? [], marker.id);
              if (JSON.stringify(storedTokenLight(token)) === JSON.stringify(update.before)) return;
              await replaceMapTokenLight(this.plugin, mapId, marker.id, update.after, update.before);
            },
          });
          this.tokenLightPlans.set(key, update);
          plan = update;
        }
      }
      const token = { ...marker };
      if (plan) writeTokenLight(token, plan.after);
      return token;
    });
  }

  private validateNote(content: string, path: string) {
    const parsed = parseYamlFrontmatter(content.replace(/^\uFEFF/, ""));
    if (!parsed.hasFrontmatter || !Object.keys(parsed.frontmatter).length) throw new Error(`Note requires valid mapping frontmatter: ${path}`);
  }

  private assertWritable(path: string) {
    vaultPath(path);
    if (!path.endsWith(".md") || (!within(path, this.campaignPath) && !within(path, "z_Beastiarity"))) {
      throw new Error(`Note destination is outside the campaign or bestiary: ${path}`);
    }
    if (path.split("/").some(part => part.startsWith("."))) throw new Error(`Hidden note destination is not supported: ${path}`);
  }

  private async exists(path: string): Promise<boolean> {
    vaultPath(path);
    return this.notes.has(path) || !!this.plugin.app.vault.getAbstractFileByPath(path)
      || await this.plugin.app.vault.adapter.exists(path);
  }

  private async readNote(path: string): Promise<string> {
    vaultPath(path);
    if (!path.endsWith(".md")) throw new Error(`Expected a Markdown note: ${path}`);
    const pending = this.notes.get(path);
    if (pending) return pending.after;
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) return this.plugin.app.vault.read(file);
    throw new Error(`Note not found or not indexed yet: ${path}`);
  }

  private listNotes(folder: string): string[] {
    vaultPath(folder);
    return [...new Set([...this.plugin.app.vault.getMarkdownFiles().map(file => file.path), ...this.notes.keys()])]
      .filter(path => within(path, folder));
  }

  /** Include adapter listings: indexed vault entries can lag behind filesystem changes. */
  private async checkFolderPath(path: string, exclusive = false): Promise<void> {
    const { vault } = this.plugin.app;
    const parts = path.split("/");
    for (let index = 0; index < parts.length; index++) {
      const prefix = parts.slice(0, index + 1).join("/");
      const parent = parts.slice(0, index).join("/");
      const loaded = vault.getAllLoadedFiles?.() ?? vault.getFiles();
      const candidates = loaded.map(entry => entry.path.split("/").slice(0, index + 1).join("/"));
      if (!parent || await vault.adapter.exists(parent) || vault.getAbstractFileByPath(parent)) {
        const listing = await vault.adapter.list(parent);
        candidates.push(...listing.files, ...listing.folders);
      }
      if (candidates.some(candidate => candidate !== prefix && candidate.toLowerCase() === prefix.toLowerCase())) {
        throw new Error(`Folder path conflicts with an existing name: ${prefix}`);
      }
      const entry = vault.getAbstractFileByPath(prefix);
      const stat = await vault.adapter.stat(prefix);
      if ((entry && !(entry instanceof TFolder)) || (stat && stat.type !== "folder")) {
        throw new Error(`Folder path is occupied by a file: ${prefix}`);
      }
      if (exclusive && index === parts.length - 1 && (entry || stat)) {
        throw new Error(`Campaign destination already exists: ${path}`);
      }
    }
  }

  private async ensureFolder(path: string, created: CreatedFolder[], exclusive = false): Promise<void> {
    if (!path) return;
    const { vault } = this.plugin.app;
    if (this.folders.size) await this.checkFolderPath(path, exclusive);
    const entry = vault.getAbstractFileByPath(path);
    if (entry instanceof TFolder) {
      if (exclusive) throw new Error(`Campaign destination already exists: ${path}`);
      return;
    }
    if (entry) throw new Error(`Folder path is occupied by a file: ${path}`);
    // A newly created folder can precede the metadata index.
    if (await vault.adapter.exists(path)) {
      if (exclusive) throw new Error(`Campaign destination already exists: ${path}`);
      const stat = await vault.adapter.stat(path);
      if (stat?.type === "folder") return;
      throw new Error(`Folder path is occupied: ${path}`);
    }
    const separator = path.lastIndexOf("/");
    if (separator >= 0) await this.ensureFolder(path.slice(0, separator), created);
    try {
      const owned = await vault.createFolder(path);
      const record: CreatedFolder = { path, entry: owned };
      created.push(record);
      record.ctime = (await vault.adapter.stat(path))?.ctime;
      if (exclusive) await this.checkFolderPath(path);
    }
    catch (error) {
      if (exclusive) throw error;
      if ((await vault.adapter.stat(path))?.type !== "folder") throw error;
    }
  }

  async commit(): Promise<void> {
    const { vault } = this.plugin.app;
    const applied: PlannedNote[] = [];
    const attemptedEffects: AuthoringEffect[] = [];
    const createdFolders: CreatedFolder[] = [];
    try {
      for (const [path, exclusive] of this.folders) {
        if (!this.canCommit()) throw new Error("Authoring stopped before all changes were saved");
        await this.ensureFolder(path, createdFolders, exclusive);
      }
      for (const note of this.notes.values()) {
        if (!this.canCommit()) throw new Error("Authoring stopped before all changes were saved");
        if (note.before === note.after) continue;
        if (note.before === null) {
          await this.ensureFolder(note.path.slice(0, note.path.lastIndexOf("/")), createdFolders);
          if (await vault.adapter.exists(note.path) || vault.getAbstractFileByPath(note.path)) throw new Error(`Destination appeared during planning: ${note.path}`);
          applied.push(note);
          await vault.create(note.path, note.after);
        } else {
          const file = vault.getAbstractFileByPath(note.path);
          if (!(file instanceof TFile)) throw new Error(`Note disappeared during planning: ${note.path}`);
          await vault.process(file, current => {
            if (current !== note.before) throw new Error(`Note changed during planning; retry with a new request ID: ${note.path}`);
            if (!applied.includes(note)) applied.push(note);
            return note.after;
          });
        }
      }
      for (const effect of this.effects) {
        if (!this.canCommit()) throw new Error("Authoring stopped before all changes were saved");
        attemptedEffects.push(effect);
        await effect.commit();
      }
      if (!this.canCommit()) throw new Error("Authoring stopped before all changes were saved");
    } catch (error) {
      const recoveryErrors: string[] = [];
      for (const effect of attemptedEffects.reverse()) {
        try { await effect.rollback(); }
        catch (recoveryError) { recoveryErrors.push(`${effect.key}: ${String(recoveryError)}`); }
      }
      for (const note of applied.reverse()) {
        try {
          const file = vault.getAbstractFileByPath(note.path);
          if (note.before === null) {
            if (!(file instanceof TFile)) {
              if (!(await vault.adapter.exists(note.path))) continue;
              if (await vault.adapter.read(note.path) !== note.after) throw new Error("Unindexed content differs; inspect the destination before retrying");
              await vault.adapter.remove(note.path);
              continue;
            }
            if (await vault.read(file) !== note.after) throw new Error("Concurrent changes were preserved; remove the created note manually if unwanted");
            await vault.delete(file);
          } else {
            if (!(file instanceof TFile)) throw new Error("Note is missing or not indexed");
            await vault.process(file, current => {
              if (current === note.before) return current;
              if (current !== note.after) throw new Error("Concurrent changes were preserved; inspect the note before retrying");
              return note.before!;
            });
          }
        } catch (recoveryError) { recoveryErrors.push(`${note.path}: ${String(recoveryError)}`); }
      }
      for (const folder of createdFolders.reverse()) {
        try {
          const entry = vault.getAbstractFileByPath(folder.path);
          const stat = await vault.adapter.stat(folder.path);
          if (!stat) continue;
          if (entry !== folder.entry || (folder.ctime !== undefined && stat.ctime !== folder.ctime)) {
            throw new Error("Folder was replaced; concurrent changes were preserved");
          }
          const listing = await vault.adapter.list(folder.path);
          if (listing.files.length || listing.folders.length) throw new Error("Folder is not empty; concurrent changes were preserved");
          // Never recursively delete a folder: a new user file may appear after the check.
          await vault.adapter.rmdir(folder.path, false);
        } catch (recoveryError) { recoveryErrors.push(`${folder.path}: ${String(recoveryError)}`); }
      }
      const failure = new Error(error instanceof Error ? error.message : String(error));
      Object.assign(failure, { recoveryErrors });
      throw failure;
    }
  }
}
