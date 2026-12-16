import { mapIdsInNote } from "../map/InlineMapBlock";
import { parseYamlFrontmatter } from "../utils/YamlFrontmatter";
import type { AuthoringContext } from "./types";
import { identifier, vaultPath, within } from "./validation";

export async function resolveLinkedMap(ctx: AuthoringContext, fields: Record<string, unknown>) {
  const notePath = vaultPath(fields.mapPath, "mapPath");
  if (!within(notePath, ctx.campaignPath) || !notePath.endsWith(".md")) {
    throw new Error("mapPath must identify a map or scene note inside the requested campaign.");
  }
  const content = await ctx.readNote(notePath);
  const ids = mapIdsInNote(content);
  const noteId = parseYamlFrontmatter(content.replace(/^\uFEFF/, "")).frontmatter.map_id;
  if (typeof noteId === "string" && noteId) ids.add(noteId);
  if (!ids.size) throw new Error(`No map is linked from ${notePath}.`);
  if (fields.mapId === undefined && ids.size > 1) throw new Error(`Multiple maps are linked from ${notePath}. Specify mapId.`);
  const mapId = identifier(fields.mapId ?? [...ids][0], "mapId");
  if (!ids.has(mapId)) throw new Error(`Map ${mapId} is not linked from ${notePath}.`);
  return { notePath, mapId };
}
