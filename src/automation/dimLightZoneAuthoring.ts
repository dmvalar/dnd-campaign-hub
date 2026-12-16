import { mapIdsInNote } from "../map/InlineMapBlock";
import { MAX_DIM_LIGHT_VERTICES, type DimLightZoneChange } from "../map/dimLightZones";
import { parseYamlFrontmatter } from "../utils/YamlFrontmatter";
import type { AuthoringPlanner } from "./types";
import { assertKeys, boolean, finiteNumber, identifier, object, string, vaultPath, within } from "./validation";

export function dimLightZonePlanner(type: DimLightZoneChange["type"] | "list"): AuthoringPlanner {
  return async (ctx, input) => {
    const fields = object(input, "dim-light zone");
    const editing = type === "create" || type === "edit";
    assertKeys(fields, ["mapPath", "mapId", ...(type === "edit" || type === "remove" ? ["zoneId"] : []),
      ...(editing ? ["name", "active", "points"] : [])], "dim-light zone");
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
    let change: DimLightZoneChange | undefined;
    let zoneId: string | undefined;
    if (editing) {
      const points = fields.points === undefined ? undefined : readVertices(fields.points);
      if (type === "create") {
        if (!points) throw new Error("Provide zone vertices in points.");
        zoneId = ctx.id("dim_zone");
        const name = string(fields.name, "name", { maxLength: 120 });
        const active = boolean(fields.active, "active", true);
        change = { type, zone: { id: zoneId, points, name, active } };
      } else {
        zoneId = identifier(fields.zoneId, "zoneId");
        const name = string(fields.name, "name", { optional: true, maxLength: 120 });
        const active = fields.active === undefined ? undefined : boolean(fields.active, "active", true);
        const changes = { ...(name !== undefined ? { name } : {}), ...(active !== undefined ? { active } : {}), ...(points ? { points } : {}) };
        if (!Object.keys(changes).length) throw new Error("Provide a name, active state or points to edit the zone.");
        change = { type, id: zoneId, changes };
      }
    } else if (type === "remove") {
      zoneId = identifier(fields.zoneId, "zoneId");
      change = { type, id: zoneId };
    }
    const zones = await ctx.dimLightZones(mapId, change);
    return { notePath, mapId, ...(zoneId ? { zoneId } : {}), zones };
  };
}

function readVertices(value: unknown) {
  if (!Array.isArray(value) || value.length < 3 || value.length > MAX_DIM_LIGHT_VERTICES) {
    throw new Error(`Provide 3–${MAX_DIM_LIGHT_VERTICES} vertices in points.`);
  }
  return value.map((entry, index) => {
    const label = `points[${index}]`;
    const point = object(entry, label);
    assertKeys(point, ["x", "y"], label);
    return { x: finiteNumber(point.x, `${label}.x`), y: finiteNumber(point.y, `${label}.y`) };
  });
}
