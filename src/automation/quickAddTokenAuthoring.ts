import { readSceneNote } from "../scene/sceneNote";
import {
  changeQuickAddTokenScene, QUICK_ADD_SCENE_ID, readQuickAddTokenScene,
  resolveQuickAddMarkerName, type QuickAddTokenChange,
} from "../scene/quickAddTokens";
import type { AuthoringContext, AuthoringPlanner } from "./types";
import { assertKeys, identifier, object, string, vaultPath, within } from "./validation";

const sceneSelectors = ["scenePath", "sceneId", "sceneName"] as const;

async function resolveScene(ctx: AuthoringContext, fields: Record<string, unknown>): Promise<string> {
  if (sceneSelectors.filter(key => fields[key] !== undefined).length !== 1) {
    throw new Error("Identify the scene with exactly one of scenePath, sceneId or sceneName.");
  }
  if (fields.scenePath !== undefined) {
    const path = vaultPath(fields.scenePath, "scenePath");
    if (!within(path, ctx.campaignPath) || !path.endsWith(".md")) throw new Error("scenePath must be a Markdown note in the requested campaign.");
    return path;
  }
  const id = fields.sceneId === undefined ? undefined : identifier(fields.sceneId, "sceneId");
  const name = id ? undefined : string(fields.sceneName, "sceneName").trim().toLowerCase();
  const matches: string[] = [];
  for (const path of ctx.listNotes(ctx.campaignPath)) {
    try {
      const { frontmatter } = readSceneNote(await ctx.readNote(path));
      if (frontmatter.type !== "scene") continue;
      const basename = path.slice(path.lastIndexOf("/") + 1, -3);
      const title = typeof frontmatter.name === "string" ? frontmatter.name : basename.replace(/^Scene \d+ - /i, "");
      if (id ? frontmatter[QUICK_ADD_SCENE_ID] === id : [title, basename].some(value => value.toLowerCase() === name)) {
        matches.push(path);
      }
    } catch { /* Unreadable or malformed unrelated notes cannot identify a scene. */ }
  }
  if (matches.length === 1) return matches[0]!;
  if (!matches.length) throw new Error(id ? `Scene ID not found in this campaign: ${id}.` : `Scene name not found: ${fields.sceneName}.`);
  throw new Error(`Scene ${id ? `ID "${id}"` : `name "${fields.sceneName}"`} is ambiguous. Use one of these scene paths: ${matches.join(", ")}.`);
}

function markerList(value: unknown, label: string, allowEmpty = false): string[] {
  if (!Array.isArray(value) || (!allowEmpty && !value.length)) throw new Error(`${label} must be ${allowEmpty ? "an" : "a nonempty"} array.`);
  return value.map(entry => string(entry, label));
}

export function quickAddTokenPlanner(action: "list" | QuickAddTokenChange["type"]): AuthoringPlanner {
  return async (ctx, input) => {
    const fields = object(input, "Quick Add Token");
    const edits = action !== "list" && action !== "create";
    assertKeys(fields, [...sceneSelectors, ...(edits ? ["widgetId", "markerIds"] : []),
      ...(action === "add" ? ["markerNames"] : [])], "Quick Add Token");
    const notePath = await resolveScene(ctx, fields);
    const markers = ctx.plugin.markerLibrary.getAllMarkers();
    let widgetId: string | undefined;
    if (action === "create") {
      widgetId = ctx.id("quick_tokens");
      const newSceneId = ctx.id("scene");
      await ctx.stageUpdate(notePath, content => changeQuickAddTokenScene(content, {
        type: "create", widgetId: widgetId!,
      }, markers, newSceneId));
    } else if (action !== "list") {
      const id = identifier(fields.widgetId, "widgetId");
      widgetId = id;
      const byName = action === "add" && fields.markerNames !== undefined;
      if (byName && fields.markerIds !== undefined) throw new Error("Use either markerIds or markerNames.");
      const markerIds = byName
        ? markerList(fields.markerNames, "markerNames").map(name => resolveQuickAddMarkerName(name, markers))
        : markerList(fields.markerIds, "markerIds", action === "reorder");
      await ctx.stageUpdate(notePath, content => changeQuickAddTokenScene(content, { type: action, widgetId: id, markerIds }, markers));
    }
    const scene = readQuickAddTokenScene(await ctx.readNote(notePath));
    if (fields.sceneId !== undefined && fields.sceneId !== scene.sceneId) throw new Error("Scene ID changed. Look up the current scene and retry.");
    const definitions = new Map(markers.map(marker => [marker.id, marker]));
    const widgets = scene.widgets.map(widget => ({
      ...widget,
      markers: widget.markerIds.map(markerId => {
        const definition = definitions.get(markerId);
        return { markerId, name: definition?.name ?? null, imageFile: definition?.imageFile ?? null };
      }),
    }));
    return { notePath, sceneId: scene.sceneId, widgets, ...(widgetId ? { widgetId } : {}) };
  };
}
