import { segmentsIntersect, type MapPoint } from "./tokenDragRoute";

export const MAX_DIM_LIGHT_VERTICES = 128;
export const DIM_LIGHT_OPACITY = 0.52;

export interface DimLightZone {
  id: string;
  name: string;
  active: boolean;
  points: MapPoint[];
}

export interface DimLightBounds { width?: number; height?: number }

export type DimLightZoneChange =
  | { type: "create"; zone: DimLightZone }
  | { type: "edit"; id: string; changes: Partial<Omit<DimLightZone, "id">> }
  | { type: "remove"; id: string };

export function validateDimLightZone(zone: DimLightZone, bounds: DimLightBounds): DimLightZone {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(zone.id)) throw new Error("Invalid dim-light zone ID.");
  if (typeof zone.name !== "string" || !zone.name.trim() || zone.name.trim().length > 120) {
    throw new Error("Enter a dim-light zone name of 1–120 characters.");
  }
  if (typeof zone.active !== "boolean") throw new Error("The zone's active state must be true or false.");
  const { points } = zone;
  if (!Array.isArray(points) || points.length < 3 || points.length > MAX_DIM_LIGHT_VERTICES) {
    throw new Error(`A zone needs 3–${MAX_DIM_LIGHT_VERTICES} vertices.`);
  }
  const maxX = bounds.width && bounds.width > 0 ? bounds.width : 100_000;
  const maxY = bounds.height && bounds.height > 0 ? bounds.height : 100_000;
  for (const point of points) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)
        || point.x < 0 || point.y < 0 || point.x > maxX || point.y > maxY) {
      throw new Error("Every zone vertex must be inside the map, in image coordinates.");
    }
  }
  if (new Set(points.map(point => `${point.x},${point.y}`)).size !== points.length) {
    throw new Error("A zone cannot repeat a vertex. The polygon closes automatically.");
  }
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    area += a.x * b.y - a.y * b.x;
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue;
      if (segmentsIntersect(a, b, points[j]!, points[(j + 1) % points.length]!)) {
        throw new Error("Zone edges cannot cross or touch other edges.");
      }
    }
  }
  if (Math.abs(area) < 0.001) throw new Error("The vertices must enclose an area.");
  return { id: zone.id, name: zone.name.trim(), active: zone.active, points: points.map(({ x, y }) => ({ x, y })) };
}

export function changeDimLightZones(zones: readonly DimLightZone[], change: DimLightZoneChange, bounds: DimLightBounds): DimLightZone[] {
  if (change.type === "create") {
    if (zones.some(zone => zone.id === change.zone.id)) throw new Error(`Zone ID already exists: ${change.zone.id}.`);
    return [...zones, validateDimLightZone(change.zone, bounds)];
  }
  const index = zones.findIndex(zone => zone.id === change.id);
  if (index < 0) throw new Error(`Dim-light zone not found: ${change.id}.`);
  const next = [...zones];
  if (change.type === "remove") next.splice(index, 1);
  else next[index] = validateDimLightZone({ ...zones[index]!, ...change.changes, id: change.id }, bounds);
  return next;
}

export function pointInDimLightPolygon(point: MapPoint, polygon: readonly MapPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

export function traceDimLightPolygon(ctx: CanvasRenderingContext2D, points: readonly MapPoint[], close = true) {
  if (!points.length) return;
  ctx.beginPath();
  ctx.moveTo(points[0]!.x, points[0]!.y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  if (close) ctx.closePath();
}

/** Coordinates are fractional and can change without changing a zone's identity. */
export function mixDimLightZoneDigest(zones: readonly DimLightZone[] | undefined, mix: (value: string) => void) {
  if (!zones?.length) return;
  mix(JSON.stringify(zones));
}
