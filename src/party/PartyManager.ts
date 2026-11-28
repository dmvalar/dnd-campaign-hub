import { App, TFile, Notice } from "obsidian";
import type {
  Party,
  PartyMemberRef,
  PartyMemberRole,
  ResolvedPartyMember,
  StoredEncounter,
  StoredEncounterCreature,
  PartyManagerData,
  PartyChangeListener,
} from "./PartyTypes";
import { parseYamlFrontmatter, updateYamlFrontmatter } from "../utils/YamlFrontmatter";

export interface PartyMemberStatUpdate {
  level?: number;
  hp?: number;
  maxHp?: number;
  thp?: number;
  ac?: number;
  initBonus?: number;
  combatDpr?: number | null;
  combatAttackBonus?: number | null;
}

export function resolveMemberHealth(fields: Record<string, unknown>, defaultMaxHp = 0) {
  const integer = (value: unknown): number | undefined => {
    if (typeof value === "string" && value.trim()) value = Number(value);
    return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
  };

  const currentHp = integer(fields.hp);
  const explicitMaxHp = integer(fields.hp_max);
  const maxHp = explicitMaxHp !== undefined && explicitMaxHp >= 0
    ? explicitMaxHp
    : Math.max(0, currentHp ?? defaultMaxHp);
  return {
    hp: Math.max(0, Math.min(maxHp, currentHp ?? maxHp)),
    maxHp,
    thp: Math.max(0, integer(fields.thp) ?? 0),
  };
}

/**
 * Self-contained party and encounter management engine.
 * Persists data in `parties.json` inside the plugin folder.
 * PC note frontmatter is the source of truth for stats —
 * the manager resolves live values on every query.
 */
export class PartyManager {
  private app: App;
  private pluginId: string;
  private filePath: string;
  private data: PartyManagerData;
  private listeners = new Set<PartyChangeListener>();
  private persistenceQueue: Promise<void> = Promise.resolve();

  constructor(app: App, pluginId: string) {
    this.app = app;
    this.pluginId = pluginId;
    this.filePath = `.obsidian/plugins/${pluginId}/parties.json`;
    this.data = PartyManager.emptyData();
  }

  private static emptyData(): PartyManagerData {
    return {
      version: "1.0.0",
      parties: [],
      encounters: {},
      defaultPartyId: "",
      rollPlayerInitiatives: 0,
    };
  }

  /* ────────────────── Persistence ────────────────── */

  async load(): Promise<void> {
    try {
      const adapter = this.app.vault.adapter;
      if (await adapter.exists(this.filePath)) {
        const content = await adapter.read(this.filePath);
        const raw = JSON.parse(content) as PartyManagerData;
        this.data = {
          ...PartyManager.emptyData(),
          ...raw,
        };
      } else {
        await this.save();
      }
    } catch (error) {
      console.error("[PartyManager] Failed to load:", error);
      this.data = PartyManager.emptyData();
    }
  }

  async save(): Promise<void> {
    try {
      await this.queuePersistence(async () => {
        await this.app.vault.adapter.write(this.filePath, JSON.stringify(this.data, null, 2));
      });
    } catch (error) {
      console.error("[PartyManager] Failed to save:", error);
    }
  }

  private queuePersistence(write: () => Promise<void>): Promise<void> {
    const result = this.persistenceQueue.then(write);
    this.persistenceQueue = result.catch(() => {});
    return result;
  }

  /* ────────────────── Listeners ────────────────── */

  onChange(fn: PartyChangeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try { fn(); } catch (e) { console.error("[PartyManager] Listener error:", e); }
    }
  }

  /* ────────────────── ID Generation ────────────────── */

  generateId(): string {
    const chars = "0123456789abcdef";
    let id = "ID_";
    for (let i = 0; i < 12; i++) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
    return id;
  }

  /* ────────────────── Party CRUD ────────────────── */

  getParties(): Party[] {
    return [...this.data.parties];
  }

  getParty(id: string): Party | undefined {
    return this.data.parties.find((p) => p.id === id);
  }

  getPartyByName(name: string): Party | undefined {
    return this.data.parties.find((p) => p.name === name);
  }

  getDefaultParty(): Party | undefined {
    if (this.data.defaultPartyId) {
      const p = this.getParty(this.data.defaultPartyId);
      if (p) return p;
    }
    return this.data.parties[0];
  }

  async createParty(name: string, campaignPath?: string): Promise<Party> {
    const party: Party = {
      id: this.generateId(),
      name,
      members: [],
      createdAt: new Date().toISOString(),
      ...(campaignPath ? { campaignPath } : {}),
    };
    this.data.parties.push(party);

    // Set as default if it's the first party
    if (this.data.parties.length === 1) {
      this.data.defaultPartyId = party.id;
    }

    await this.save();
    this.emit();
    return party;
  }

  async deleteParty(id: string): Promise<boolean> {
    const idx = this.data.parties.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    this.data.parties.splice(idx, 1);

    if (this.data.defaultPartyId === id) {
      this.data.defaultPartyId = this.data.parties[0]?.id || "";
    }

    await this.save();
    this.emit();
    return true;
  }

  async renameParty(id: string, newName: string): Promise<boolean> {
    const party = this.getParty(id);
    if (!party) return false;
    party.name = newName;
    await this.save();
    this.emit();
    return true;
  }

  async setDefaultParty(id: string): Promise<void> {
    this.data.defaultPartyId = id;
    await this.save();
    this.emit();
  }

  /* ────────────────── Member Management ────────────────── */

  async addMember(partyId: string, notePath: string, name: string, role?: PartyMemberRole): Promise<boolean> {
    const party = this.getParty(partyId);
    if (!party) return false;

    // Prevent duplicates
    if (party.members.some((m) => m.notePath === notePath)) return false;

    const ref: PartyMemberRef = { notePath, name };
    if (role && role !== "pc") ref.role = role;
    party.members.push(ref);
    await this.save();
    this.emit();
    return true;
  }

  /** Convenience: add an NPC or creature as a companion. */
  async addCompanion(partyId: string, notePath: string, name: string): Promise<boolean> {
    return this.addMember(partyId, notePath, name, "companion");
  }

  async removeMember(partyId: string, notePath: string): Promise<boolean> {
    const party = this.getParty(partyId);
    if (!party) return false;

    const idx = party.members.findIndex((m) => m.notePath === notePath);
    if (idx < 0) return false;

    party.members.splice(idx, 1);
    await this.save();
    this.emit();
    return true;
  }

  async setMemberAbsent(partyId: string, notePath: string, absent: boolean): Promise<boolean> {
    const party = this.getParty(partyId);
    if (!party) return false;

    const member = party.members.find((m) => m.notePath === notePath);
    if (!member) return false;

    if (absent) {
      member.absent = true;
    } else {
      delete member.absent;
    }

    await this.save();
    this.emit();
    return true;
  }

  async markAllPresent(partyId: string): Promise<number> {
    const party = this.getParty(partyId);
    if (!party) return 0;

    let changed = 0;
    for (const member of party.members) {
      if (member.absent) {
        delete member.absent;
        changed++;
      }
    }

    if (changed > 0) {
      await this.save();
      this.emit();
    }
    return changed;
  }

  /** Update the cached display name for a member (e.g. after a rename). */
  async updateMemberName(notePath: string, newName: string): Promise<void> {
    let changed = false;
    for (const party of this.data.parties) {
      const member = party.members.find((m) => m.notePath === notePath);
      if (member && member.name !== newName) {
        member.name = newName;
        changed = true;
      }
    }
    if (changed) {
      await this.save();
      this.emit();
    }
  }

  /** Reorder a member within a party (move from one index to another). */
  async reorderMember(partyId: string, fromIndex: number, toIndex: number): Promise<boolean> {
    const party = this.getParty(partyId);
    if (!party) return false;
    if (fromIndex < 0 || fromIndex >= party.members.length) return false;
    if (toIndex < 0 || toIndex >= party.members.length) return false;
    if (fromIndex === toIndex) return false;

    const [member] = party.members.splice(fromIndex, 1);
    party.members.splice(toIndex, 0, member!);
    await this.save();
    this.emit();
    return true;
  }

  /** Remove a member from all parties by note path (used on file delete). */
  async removeMemberByPath(notePath: string): Promise<number> {
    let removed = 0;
    for (const party of this.data.parties) {
      const idx = party.members.findIndex((m) => m.notePath === notePath);
      if (idx >= 0) {
        party.members.splice(idx, 1);
        removed++;
      }
    }
    if (removed > 0) {
      await this.save();
      this.emit();
    }
    return removed;
  }

  /** Update stored note path when a PC note is renamed / moved. */
  async updateMemberPath(oldPath: string, newPath: string): Promise<void> {
    let changed = false;
    for (const party of this.data.parties) {
      const member = party.members.find((m) => m.notePath === oldPath);
      if (member) {
        member.notePath = newPath;
        changed = true;
      }
    }
    if (changed) {
      await this.save();
      this.emit();
    }
  }

  /* ────────────────── Smart Party Resolution ────────────────── */

  /**
   * Resolve the "best" party given optional context.
   * Priority: explicit ID → campaignPath match → campaign-name convention → default → first.
   */
  resolveParty(partyIdOrName?: string, campaignName?: string): Party | undefined {
    const parties = this.data.parties;
    if (parties.length === 0) return undefined;

    // 1. Explicit match by ID or name
    if (partyIdOrName) {
      const match = parties.find(
        (p) => p.id === partyIdOrName || p.name === partyIdOrName,
      );
      if (match) return match;
    }

    if (campaignName) {
      // 2a. Match by campaignPath (e.g. "ttrpgs/Frozen Sick")
      const byPath = parties.find((p) => p.campaignPath === campaignName);
      if (byPath) return byPath;

      // 2b. Match by campaignPath ending with the campaign name
      const byPathEnd = parties.find((p) =>
        p.campaignPath && p.campaignPath.split("/").pop() === campaignName,
      );
      if (byPathEnd) return byPathEnd;

      // 2c. Convention: "<CampaignName> Party"
      const partyName = `${campaignName} Party`;
      const match = parties.find((p) => p.name === partyName);
      if (match) return match;
    }

    // 3. Default
    return this.getDefaultParty();
  }

  /**
   * Resolve party from a vault file path by extracting the campaign name.
   * Looks for "ttrpgs/<CampaignName>/..." in the path.
   */
  resolvePartyFromPath(filePath: string, partyIdOverride?: string): Party | undefined {
    let campaignName = "";
    const pathParts = filePath.split("/");
    const ttrpgsIndex = pathParts.indexOf("ttrpgs");
    if (ttrpgsIndex >= 0 && ttrpgsIndex < pathParts.length - 1) {
      campaignName = pathParts[ttrpgsIndex + 1] || "";
    }
    return this.resolveParty(partyIdOverride, campaignName);
  }

  /**
   * Cascading party resolution from a note's context.
   * Walks: note frontmatter (party_id / selected_party_id) →
   *        campaign folder path → default party.
   */
  resolvePartyForNote(notePath: string): Party | undefined {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (file instanceof TFile) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter;
      if (fm) {
        // Check note-level party_id or selected_party_id
        const notePartyId = fm.party_id || fm.selected_party_id;
        if (notePartyId) {
          const match = this.getParty(notePartyId) ||
            this.data.parties.find((p) => p.name === notePartyId);
          if (match) return match;
        }

        // Check campaign_path frontmatter
        if (fm.campaign_path) {
          const match = this.resolveParty(undefined, fm.campaign_path);
          if (match) return match;
        }

        // Check campaign frontmatter (bare name)
        if (fm.campaign) {
          const match = this.resolveParty(undefined, fm.campaign);
          if (match) return match;
        }
      }
    }

    // Fall back to path-based resolution
    return this.resolvePartyFromPath(notePath);
  }

  /** Get all parties bound to a specific campaign path. */
  getPartiesForCampaign(campaignPath: string): Party[] {
    const normalised = campaignPath.replace(/\\/g, "/");
    return this.data.parties.filter((p) => p.campaignPath === normalised);
  }

  /** Set (or clear) the campaign path on a party. */
  async setCampaignPath(partyId: string, campaignPath: string | undefined): Promise<boolean> {
    const party = this.getParty(partyId);
    if (!party) return false;
    if (campaignPath) {
      party.campaignPath = campaignPath.replace(/\\/g, "/");
    } else {
      delete party.campaignPath;
    }
    await this.save();
    this.emit();
    return true;
  }

  /* ────────────────── Live Stats Resolution ────────────────── */

  /**
   * Resolve live stats for all members of a party from vault frontmatter.
   * This is the canonical way to get party member data — never use stale caches.
   */
  async resolveMembers(partyId: string): Promise<ResolvedPartyMember[]> {
    const party = this.getParty(partyId);
    if (!party) return [];

    const results: ResolvedPartyMember[] = [];
    for (const ref of party.members) {
      const resolved = await this.resolveMemberFromNote(ref.notePath, ref.role, ref.absent === true);
      if (resolved) {
        results.push(resolved);
      }
    }
    return results;
  }

  /**
   * Resolve a single member's stats from their vault note frontmatter.
   */
  async resolveMemberFromNote(notePath: string, role?: PartyMemberRole, absent = false): Promise<ResolvedPartyMember | null> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return null;

    const content = await this.app.vault.read(file);
    const parsed = parseYamlFrontmatter(content);
    if (!parsed.hasFrontmatter) return null;
    const fm = parsed.frontmatter;
    if (Object.keys(fm).length === 0) return null;
    const text = (value: unknown): string | undefined => value == null || value === "" ? undefined : String(value);
    const int = (value: unknown): number => parseInt(String(value ?? ""));
    const optionalNumber = (value: unknown): number | undefined => {
      if (value == null || value === "") return undefined;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    };

    return {
      name: text(fm.name) || file.basename,
      notePath,
      level: int(fm.level) || (fm.cr != null ? this.estimateLevelFromCR(String(fm.cr)) : 1),
      ...resolveMemberHealth(fm),
      ac: int(fm.ac) || 10,
      initBonus: parseInt(String(fm.init_bonus || "0").replace(/[^-\d]/g, "")) || 0,
      combatDpr: optionalNumber(fm.combat_dpr),
      combatAttackBonus: optionalNumber(fm.combat_attack_bonus),
      tokenId: text(fm.token_id),
      player: text(fm.player),
      race: text(fm.race) || text(fm.type),
      class: text(fm.class) || text(fm.subtype),
      enabled: fm.enabled !== false,
      absent,
      role: role || "pc",
      cr: fm.cr != null ? String(fm.cr) : undefined,
    };
  }

  async updateMemberStats(notePath: string, updates: PartyMemberStatUpdate): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return false;

    const content = await this.app.vault.read(file);
    const parsed = parseYamlFrontmatter(content);
    if (!parsed.hasFrontmatter) return false;

    const currentHp = parseInt(String(parsed.frontmatter.hp ?? parsed.frontmatter.hp_max ?? "0")) || 0;
    const currentMaxHp = parseInt(String(parsed.frontmatter.hp_max ?? parsed.frontmatter.hp ?? "0")) || 0;
    const nextMaxHp = updates.maxHp !== undefined ? Math.max(1, Math.round(updates.maxHp)) : currentMaxHp;

    const nextContent = updateYamlFrontmatter(content, (frontmatter) => {
      const out = { ...frontmatter };
      if (updates.level !== undefined) out.level = Math.max(1, Math.min(20, Math.round(updates.level)));
      if (updates.maxHp !== undefined) out.hp_max = nextMaxHp;
      if (updates.hp !== undefined) out.hp = Math.max(0, Math.min(nextMaxHp || Math.round(updates.hp), Math.round(updates.hp)));
      else if (updates.maxHp !== undefined) out.hp = Math.max(0, Math.min(nextMaxHp, currentHp));
      if (updates.thp !== undefined) out.thp = Math.max(0, Math.round(updates.thp));
      if (updates.ac !== undefined) out.ac = Math.max(0, Math.round(updates.ac));
      if (updates.initBonus !== undefined) out.init_bonus = Math.round(updates.initBonus);
      if (updates.combatDpr !== undefined) {
        if (updates.combatDpr === null) delete out.combat_dpr;
        else out.combat_dpr = Math.max(0, Math.round(updates.combatDpr * 10) / 10);
      }
      if (updates.combatAttackBonus !== undefined) {
        if (updates.combatAttackBonus === null) delete out.combat_attack_bonus;
        else out.combat_attack_bonus = Math.round(updates.combatAttackBonus * 10) / 10;
      }
      return out;
    });

    if (nextContent === content) return true;
    await this.app.vault.modify(file, nextContent);
    this.emit();
    return true;
  }

  async longRest(partyId: string): Promise<number> {
    const members = await this.resolveMembers(partyId);
    let updated = 0;
    for (const member of members) {
      if (member.maxHp <= 0) continue;
      if (await this.updateMemberStats(member.notePath, { hp: member.maxHp, thp: 0 })) {
        updated++;
      }
    }
    return updated;
  }

  /**
   * Estimate an effective PC level from a creature's CR.
   * Used when a companion NPC has CR but no explicit level field.
   * Based on D&D 5e guidelines: CR roughly maps to the level of a party
   * that would find the creature a medium challenge (1:1).
   */
  private estimateLevelFromCR(cr: string): number {
    const crMap: Record<string, number> = {
      "0": 1, "1/8": 1, "1/4": 1, "1/2": 1,
      "1": 1, "2": 2, "3": 3, "4": 4, "5": 5,
      "6": 6, "7": 7, "8": 8, "9": 9, "10": 10,
      "11": 11, "12": 12, "13": 13, "14": 14, "15": 15,
      "16": 16, "17": 17, "18": 18, "19": 19, "20": 20,
    };
    const trimmed = cr.trim();
    if (crMap[trimmed] !== undefined) return crMap[trimmed];
    const numeric = parseFloat(trimmed);
    return isNaN(numeric) ? 1 : Math.max(1, Math.round(numeric));
  }

  /**
   * Get or create a campaign party (convention: "<CampaignName> Party").
   * Used by PC creation / import flows and campaign creation.
   */
  async getOrCreateCampaignParty(campaignName: string, campaignPath?: string): Promise<Party> {
    const partyName = `${campaignName} Party`;
    const existing = this.getPartyByName(partyName);
    if (existing) {
      // Backfill campaignPath if it was created before this feature
      if (campaignPath && !existing.campaignPath) {
        await this.setCampaignPath(existing.id, campaignPath);
      }
      return existing;
    }
    return this.createParty(partyName, campaignPath);
  }

  /** A new campaign owns only its newly created party, never existing roster state. */
  prepareCampaignPartyCreate(party: Party): { commit(): Promise<void>; rollback(): Promise<void> } {
    const owned = structuredClone(party);
    const snapshot = JSON.stringify(owned);
    const conflicts = (entry: Party) => entry.id === owned.id || entry.name.toLowerCase() === owned.name.toLowerCase()
      || (!!owned.campaignPath && entry.campaignPath?.toLowerCase() === owned.campaignPath.toLowerCase());
    let attempted = false;
    let previousDefault = "";
    let previousDiskDefault = "";
    return {
      commit: () => this.queuePersistence(async () => {
        if (this.data.parties.some(conflicts)) throw new Error(`Campaign party already exists: ${owned.name}`);
        const adapter = this.app.vault.adapter;
        if (!(await adapter.exists(this.filePath))) throw new Error("Party storage is missing; reload the plugin before creating a campaign");
        previousDefault = this.data.defaultPartyId;
        await adapter.process(this.filePath, content => {
          const stored = JSON.parse(content) as PartyManagerData;
          if (!Array.isArray(stored.parties)) throw new Error("Party storage is invalid");
          if (stored.parties.some(conflicts)) throw new Error(`Campaign party already exists on disk: ${owned.name}`);
          previousDiskDefault = stored.defaultPartyId;
          const first = stored.parties.length === 0;
          stored.parties.push(owned);
          if (first) stored.defaultPartyId = owned.id;
          attempted = true;
          return JSON.stringify(stored, null, 2);
        });
        // Ordinary roster actions can mutate memory while persistence is awaited.
        if (this.data.parties.some(conflicts)) throw new Error(`Campaign party appeared during creation: ${owned.name}`);
        const first = this.data.parties.length === 0;
        this.data.parties.push(owned);
        if (first && this.data.defaultPartyId === previousDefault) this.data.defaultPartyId = owned.id;
        this.emit();
      }),
      rollback: () => this.queuePersistence(async () => {
        if (!attempted) return;
        const current = this.getParty(owned.id);
        if (current && JSON.stringify(current) !== snapshot) throw new Error(`Campaign party changed after creation: ${owned.name}`);
        const adapter = this.app.vault.adapter;
        if (await adapter.exists(this.filePath)) {
          await adapter.process(this.filePath, content => {
            const stored = JSON.parse(content) as PartyManagerData;
            if (!Array.isArray(stored.parties)) throw new Error("Party storage is invalid");
            const entry = stored.parties.find(item => item.id === owned.id);
            if (!entry) return content;
            if (JSON.stringify(entry) !== snapshot) throw new Error(`Campaign party changed on disk: ${owned.name}`);
            stored.parties = stored.parties.filter(item => item.id !== owned.id);
            if (stored.defaultPartyId === owned.id) {
              stored.defaultPartyId = stored.parties.some(item => item.id === previousDiskDefault)
                ? previousDiskDefault : stored.parties[0]?.id ?? "";
            }
            return JSON.stringify(stored, null, 2);
          });
        }
        if (current) this.data.parties = this.data.parties.filter(item => item.id !== owned.id);
        if (this.data.defaultPartyId === owned.id) {
          this.data.defaultPartyId = this.getParty(previousDefault) ? previousDefault : this.data.parties[0]?.id ?? "";
        }
        attempted = false;
        this.emit();
      }),
    };
  }

  /**
   * Register a PC into the appropriate campaign party.
   * Creates the party if it doesn't exist.
   */
  async registerPC(
    pcName: string,
    pcNotePath: string,
    campaignName: string,
  ): Promise<void> {
    // Derive campaignPath from pcNotePath: "ttrpgs/CampaignName/PCs/Foo.md" → "ttrpgs/CampaignName"
    let campaignPath: string | undefined;
    const parts = pcNotePath.split("/");
    const ttrpgsIdx = parts.indexOf("ttrpgs");
    if (ttrpgsIdx >= 0 && ttrpgsIdx + 1 < parts.length) {
      campaignPath = parts.slice(0, ttrpgsIdx + 2).join("/");
    }

    const party = await this.getOrCreateCampaignParty(campaignName, campaignPath);

    // Check for duplicate
    if (party.members.some((m) => m.notePath === pcNotePath || m.name === pcName)) {
      return;
    }

    await this.addMember(party.id, pcNotePath, pcName);
  }

  /* ────────────────── Encounter Storage ────────────────── */

  getEncounter(name: string): StoredEncounter | undefined {
    return this.data.encounters[name];
  }

  getAllEncounters(): Record<string, StoredEncounter> {
    return { ...this.data.encounters };
  }

  /** Update encounter source notes after a scene move, applying each mapping once. */
  async remapEncounterNotePaths(paths: ReadonlyMap<string, string>): Promise<void> {
    if (paths.size === 0) return;
    let changed = false;
    await this.queuePersistence(async () => {
      const encounters = { ...this.data.encounters };
      const updates: Array<{ name: string; before: string; after: string }> = [];
      for (const [name, encounter] of Object.entries(this.data.encounters)) {
        if (!encounter.notePath) continue;
        const after = paths.get(encounter.notePath);
        if (after === undefined || after === encounter.notePath) continue;
        if (!after) throw new Error("An encounter note path cannot be empty.");
        updates.push({ name, before: encounter.notePath, after });
        encounters[name] = { ...encounter, notePath: after };
      }
      if (updates.length === 0) return;

      // Stage paths until persistence succeeds so a failed scene batch can roll back.
      await this.app.vault.adapter.write(this.filePath, JSON.stringify({ ...this.data, encounters }, null, 2));
      for (const { name, before, after } of updates) {
        const current = this.data.encounters[name];
        if (current?.notePath === before) current.notePath = after;
      }
      changed = true;
    });
    if (changed) this.emit();
  }

  async saveEncounter(name: string, encounter: StoredEncounter): Promise<void> {
    this.data.encounters[name] = encounter;
    await this.save();
    this.emit();
  }

  /** Create-only automation effect; failures propagate and rollback checks ownership. */
  prepareEncounterCreate(name: string, encounter: StoredEncounter): { commit(): Promise<void>; rollback(): Promise<void> } {
    const owned = structuredClone(encounter);
    const snapshot = JSON.stringify(owned);
    let attempted = false;
    return {
      commit: () => this.queuePersistence(async () => {
        if (Object.keys(this.data.encounters).some(key => key.toLowerCase() === name.toLowerCase())) {
          throw new Error(`Stored encounter already exists: ${name}`);
        }
        const encounters = { ...this.data.encounters, [name]: owned };
        attempted = true;
        await this.app.vault.adapter.write(this.filePath, JSON.stringify({ ...this.data, encounters }, null, 2));
        this.data.encounters[name] = owned;
        this.emit();
      }),
      rollback: () => this.queuePersistence(async () => {
        if (!attempted) return;
        const current = this.data.encounters[name];
        if (current && JSON.stringify(current) !== snapshot) throw new Error(`Stored encounter changed after creation: ${name}`);
        const adapter = this.app.vault.adapter;
        if (await adapter.exists(this.filePath)) {
          await adapter.process(this.filePath, content => {
            const stored = JSON.parse(content) as PartyManagerData;
            const entry = stored.encounters?.[name];
            if (!entry) return content;
            if (JSON.stringify(entry) !== snapshot) throw new Error(`Stored encounter changed on disk: ${name}`);
            delete stored.encounters[name];
            return JSON.stringify(stored, null, 2);
          });
        }
        if (current) delete this.data.encounters[name];
        attempted = false;
        this.emit();
      }),
    };
  }

  async deleteEncounter(name: string): Promise<boolean> {
    if (!this.data.encounters[name]) return false;
    delete this.data.encounters[name];
    await this.save();
    this.emit();
    return true;
  }

  /**
   * Build a StoredEncounter from creature and party member data.
   * Convenience method used by the EncounterBuilder.
   */
  buildEncounter(
    name: string,
    creatures: StoredEncounterCreature[],
    notePath?: string,
  ): StoredEncounter {
    return {
      name,
      notePath,
      creatures,
      started: false,
      round: 1,
    };
  }

  /**
   * Format a resolved party member as a StoredEncounterCreature for encounter storage.
   */
  memberToEncounterCreature(member: ResolvedPartyMember): StoredEncounterCreature {
    return {
      name: member.name,
      display: member.name,
      hp: member.maxHp,
      maxHP: member.maxHp,
      currentHP: member.hp,
      tempHP: member.thp,
      ac: member.ac,
      currentAC: member.ac,
      initiative: 0,
      modifier: member.initBonus,
      level: member.level,
      player: true,
      friendly: false,
      hidden: false,
      enabled: true,
      notePath: member.notePath,
      tokenId: member.tokenId,
      id: this.generateId(),
      statuses: [],
    };
  }

  /* ────────────────── Settings ────────────────── */

  /** Whether to auto-roll initiative for PCs (0=no, 1=yes, 2=let players). */
  get rollPlayerInitiatives(): 0 | 1 | 2 {
    return this.data.rollPlayerInitiatives;
  }

  async setRollPlayerInitiatives(value: 0 | 1 | 2): Promise<void> {
    this.data.rollPlayerInitiatives = value;
    await this.save();
  }

  /* ────────────────── Sync Utilities ────────────────── */

  /**
   * Sync all member display names from vault frontmatter.
   * Call this on plugin load or when notes are renamed.
   */
  async syncAllMemberNames(): Promise<void> {
    let changed = false;
    for (const party of this.data.parties) {
      for (const member of party.members) {
        const file = this.app.vault.getAbstractFileByPath(member.notePath);
        if (file instanceof TFile) {
          const cache = this.app.metadataCache.getFileCache(file);
          const name = cache?.frontmatter?.name || file.basename;
          if (member.name !== name) {
            member.name = name;
            changed = true;
          }
        }
      }
    }
    if (changed) {
      await this.save();
      this.emit();
    }
  }

  /**
   * Remove members whose notes no longer exist in the vault.
   * Returns the number of orphaned members removed.
   */
  async pruneOrphanedMembers(): Promise<number> {
    let removed = 0;
    for (const party of this.data.parties) {
      const before = party.members.length;
      party.members = party.members.filter((m) => {
        const file = this.app.vault.getAbstractFileByPath(m.notePath);
        return file instanceof TFile;
      });
      removed += before - party.members.length;
    }
    if (removed > 0) {
      await this.save();
      this.emit();
    }
    return removed;
  }

  /**
   * Check if a PC note path exists in any party.
   */
  isRegistered(notePath: string): boolean {
    return this.data.parties.some((p) =>
      p.members.some((m) => m.notePath === notePath),
    );
  }

  /**
   * Find which parties a PC belongs to.
   */
  getPartiesForMember(notePath: string): Party[] {
    return this.data.parties.filter((p) =>
      p.members.some((m) => m.notePath === notePath),
    );
  }
}
