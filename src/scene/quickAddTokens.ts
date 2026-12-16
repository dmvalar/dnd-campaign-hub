import type { App, TFile } from "obsidian";
import { updateAuthoringFrontmatter } from "../automation/frontmatter";
import { identifier } from "../automation/validation";
import type { MarkerDefinition } from "../marker/MarkerTypes";
import { standaloneCodeBlocks, type StandaloneCodeBlock } from "../map-views/removeMapCodeBlocks";
import { readSceneNote } from "./sceneNote";

export const QUICK_ADD_TOKEN_BLOCK = "dnd-quick-add-token";
export const QUICK_ADD_SCENE_ID = "dnd_hub_scene_id";

export interface QuickAddTokenWidget {
  widgetId: string;
  markerIds: string[];
}

export type QuickAddTokenChange =
  | { type: "create"; widgetId: string }
  | { type: "add" | "remove" | "reorder"; widgetId: string; markerIds: string[] };

export function parseQuickAddTokenWidget(source: string): QuickAddTokenWidget {
  const fields = JSON.parse(source);
  const widgetId = identifier(fields?.widgetId, "widgetId");
  if (!Array.isArray(fields.markerIds) || fields.markerIds.some((id: unknown) => typeof id !== "string" || !id.trim())) {
    throw new Error(`Widget ${widgetId} must contain a list of marker IDs.`);
  }
  const markerIds: string[] = fields.markerIds;
  if (new Set(markerIds).size !== markerIds.length) throw new Error(`Widget ${widgetId} contains duplicate markers.`);
  return { widgetId, markerIds };
}

export function readQuickAddTokenScene(content: string) {
  const note = readSceneNote(content);
  if (note.frontmatter.type !== "scene") throw new Error("Quick Add Token widgets require a scene note.");
  const rawId = note.frontmatter[QUICK_ADD_SCENE_ID];
  const sceneId = rawId === undefined ? null : identifier(rawId, "sceneId");
  const blocks = new Map<string, StandaloneCodeBlock>();
  const widgets: QuickAddTokenWidget[] = [];
  for (const block of standaloneCodeBlocks(content)) {
    if (block.language !== QUICK_ADD_TOKEN_BLOCK) continue;
    const widget = parseQuickAddTokenWidget(block.source);
    if (blocks.has(widget.widgetId)) throw new Error(`Duplicate widget ID: ${widget.widgetId}.`);
    blocks.set(widget.widgetId, block);
    widgets.push(widget);
  }
  return { sceneId, widgets, blocks, eol: note.eol };
}

export function changeQuickAddTokenScene(
  content: string, change: QuickAddTokenChange, markers: readonly MarkerDefinition[], newSceneId?: string,
): string {
  const { sceneId, widgets, blocks, eol } = readQuickAddTokenScene(content);
  const widget = widgets.find(item => item.widgetId === change.widgetId);
  if (change.type === "create") {
    if (widget) throw new Error(`Widget ID already exists: ${change.widgetId}.`);
    const widgetId = identifier(change.widgetId, "widgetId");
    const block = [`\`\`\`${QUICK_ADD_TOKEN_BLOCK}`, JSON.stringify({ widgetId, markerIds: [] }), "\`\`\`", ""].join(eol);
    let updated = content + eol + eol + block;
    if (!readQuickAddTokenScene(updated).blocks.has(widgetId)) {
      throw new Error("Close the unfinished code block or comment at the end of the scene before inserting a widget.");
    }
    if (!sceneId) {
      const id = identifier(newSceneId, "sceneId");
      updated = updateAuthoringFrontmatter(updated, fields => ({ ...fields, [QUICK_ADD_SCENE_ID]: id }));
    }
    return updated;
  }
  if (!widget || !sceneId) throw new Error(`Quick Add Token widget not found in this scene: ${change.widgetId}.`);
  const existing = widget.markerIds;
  const requested = change.markerIds;
  let markerIds: string[];
  if (change.type === "add") {
    const available = new Set(markers.map(marker => marker.id));
    for (const id of requested) if (!available.has(id)) throw new Error(`Marker ID not found in the library: ${id}.`);
    markerIds = [...new Set([...existing, ...requested])];
  } else {
    for (const id of requested) if (!existing.includes(id)) throw new Error(`Marker ID is not in this widget: ${id}.`);
    if (change.type === "remove") markerIds = existing.filter(id => !requested.includes(id));
    else {
      if (requested.length !== existing.length || new Set(requested).size !== existing.length) {
        throw new Error("Reordering requires every current marker ID exactly once. Reload the widget and try again.");
      }
      markerIds = requested;
    }
  }
  if (JSON.stringify(existing) === JSON.stringify(markerIds)) return content;
  const block = blocks.get(widget.widgetId)!;
  return content.slice(0, block.bodyStart) + JSON.stringify({ widgetId: widget.widgetId, markerIds }) + eol
    + content.slice(block.bodyEnd);
}

export function resolveQuickAddMarkerName(name: string, markers: readonly MarkerDefinition[]): string {
  const matches = markers.filter(marker => marker.name.toLowerCase() === name.trim().toLowerCase());
  if (matches.length === 1) return matches[0]!.id;
  if (!matches.length) throw new Error(`No marker named "${name}" in the library.`);
  throw new Error(`Marker name "${name}" is ambiguous. Use one of these marker IDs: ${matches.map(marker => marker.id).join(", ")}.`);
}

export async function saveQuickAddTokenChange(
  app: App, file: TFile, change: QuickAddTokenChange, getMarkers: () => readonly MarkerDefinition[],
) {
  const sceneId = change.type === "create" ? `scene_${crypto.randomUUID()}` : undefined;
  return app.vault.process(file, content => changeQuickAddTokenScene(content, change, getMarkers(), sceneId));
}
