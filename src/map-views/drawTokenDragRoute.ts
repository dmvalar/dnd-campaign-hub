import type { TokenDragRuler } from "../map/tokenDragRoute";

export function drawTokenDragRoute(
  ctx: CanvasRenderingContext2D, route: TokenDragRuler, gridHeight: number, scale: number, unit: string,
) {
  const start = route.points[0];
  const end = route.points[route.points.length - 1];
  if (!start || !end) return;

  ctx.save();
  if (route.points.length > 1) {
    ctx.strokeStyle = '#ffff00';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 4]);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    for (let i = 1; i < route.points.length; i++) {
      const point = route.points[i]!;
      ctx.lineTo(point.x, point.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const rounded = route.climbDist > 0
    ? Math.max(scale, Math.round(Math.hypot(route.totalDist, route.climbDist) / scale) * scale)
    : route.totalDist;
  const distance = Number(rounded.toFixed(3));
  const climb = route.climbDist > 0 ? ` (↕${route.climbDist}ft)` : '';
  const label = `${distance} ${unit}${climb}`;
  ctx.font = 'bold 22px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const x = end.x;
  const y = end.y - gridHeight * 0.8;
  const pillWidth = ctx.measureText(label).width + 20;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
  ctx.beginPath();
  ctx.roundRect(x - pillWidth / 2, y - 17, pillWidth, 34, 8);
  ctx.fill();
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 4;
  ctx.strokeText(label, x, y);
  ctx.fillStyle = '#ffff00';
  ctx.fillText(label, x, y);
  ctx.restore();
}
