import { traceDimLightPolygon, type DimLightZone } from "../map/dimLightZones";

export function drawDimLightZoneMask(ctx: CanvasRenderingContext2D, zones: readonly DimLightZone[]) {
  ctx.fillStyle = "#fff";
  for (const zone of zones) {
    if (!zone.active || !Array.isArray(zone.points) || zone.points.length < 3) continue;
    traceDimLightPolygon(ctx, zone.points);
    ctx.fill();
  }
}

/** Ordered manual hide regions, with later reveal regions acting as cutouts. */
export function drawDimLightObscurers(ctx: CanvasRenderingContext2D, regions: readonly any[]) {
  ctx.fillStyle = "#fff";
  for (const region of regions) {
    if (region.type !== "hide" && region.type !== "reveal") continue;
    ctx.globalCompositeOperation = region.type === "hide" ? "source-over" : "destination-out";
    if (region.shape === "polygon" && region.points?.length >= 3) traceDimLightPolygon(ctx, region.points);
    else {
      ctx.beginPath();
      if (region.shape === "rect") ctx.rect(region.x, region.y, region.width, region.height);
      else if (region.shape === "circle") ctx.arc(region.cx, region.cy, region.radius, 0, Math.PI * 2);
      else continue;
    }
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";
}
