import type { TFile } from "obsidian";
import type DndCampaignHubPlugin from "../main";
import { mapIdsInNote } from "../map/InlineMapBlock";
import { resolveNoteReference } from "../session/adventureScenes";
import { readSceneNote } from "./sceneNote";

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value ? [value] : [];
}

function linkedNotes(plugin: DndCampaignHubPlugin, file: TFile, extra: unknown[]) {
  const cache = plugin.app.metadataCache.getFileCache(file);
  const cached = [...(cache?.links ?? []), ...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])];
  const links = [...cached.map(entry => entry.link), ...extra];
  const notes = new Map<string, TFile>();
  for (const reference of links) {
    const linked = resolveNoteReference(plugin.app, reference, file.path);
    if (linked?.extension === "md" && linked !== file) notes.set(linked.path, linked);
  }
  return [...notes.values()];
}

export async function quickAddTargetMaps(plugin: DndCampaignHubPlugin, scene: TFile, content: string) {
  const { frontmatter } = readSceneNote(content);
  const ids = mapIdsInNote(content);
  if (typeof frontmatter.map_id === "string") ids.add(frontmatter.map_id);
  const explicit = list(frontmatter.map_paths);
  const linked = linkedNotes(plugin, scene, explicit);
  const explicitPaths = new Set(explicit.map(reference => resolveNoteReference(plugin.app, reference, scene.path)?.path));
  for (const note of linked) {
    const fields = plugin.app.metadataCache.getFileCache(note)?.frontmatter;
    if (typeof fields?.map_id === "string" && fields.map_id) ids.add(fields.map_id);
    else if (!fields?.type || fields.type === "map" || explicitPaths.has(note.path)) {
      for (const id of mapIdsInNote(await plugin.app.vault.cachedRead(note))) ids.add(id);
    }
  }
  const maps = await Promise.all([...ids].filter(Boolean).map(async id => {
    // Map IDs identify files in the annotations directory.
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return undefined;
    const data = await plugin.loadMapAnnotations(id);
    return data.imageFile ? { id, name: typeof data.name === "string" && data.name ? data.name : id } : undefined;
  }));
  return maps.filter(map => map !== undefined);
}

export function suggestedQuickAddMarkers(plugin: DndCampaignHubPlugin, scene: TFile, content: string): Set<string> {
  const { frontmatter } = readSceneNote(content);
  const ids = new Set<string>();
  const add = (id: unknown) => {
    if (typeof id === "string" && id) ids.add(id);
  };
  const addNote = (path: unknown, source: string) => {
    const target = resolveNoteReference(plugin.app, path, source);
    if (target) add(plugin.app.metadataCache.getFileCache(target)?.frontmatter?.token_id);
  };
  const addRows = (rows: unknown, source: string) => {
    for (const row of list(rows)) {
      if (!row || typeof row !== "object") continue;
      const fields = row as Record<string, unknown>;
      add(fields.token_id ?? fields.tokenId);
      addNote(fields.path ?? fields.note_path ?? fields.notePath, source);
    }
  };
  const addEncounter = (name: unknown) => {
    if (typeof name === "string" && name) addRows(plugin.partyManager.getEncounter(name)?.creatures, scene.path);
  };
  addRows(frontmatter.encounter_creatures, scene.path);
  addEncounter(frontmatter.tracker_encounter);
  const notes = linkedNotes(plugin, scene, [...list(frontmatter.npc_paths), ...list(frontmatter.encounter_file)]);
  for (const note of notes) {
    const fields = plugin.app.metadataCache.getFileCache(note)?.frontmatter;
    if (!fields) continue;
    add(fields.token_id);
    if (fields.type === "encounter") {
      addRows(fields.creatures, note.path);
      addRows(fields.party_members, note.path);
      addEncounter(fields.name);
    }
  }
  return ids;
}
