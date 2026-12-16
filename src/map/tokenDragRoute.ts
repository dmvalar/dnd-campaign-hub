export interface MapPoint { x: number; y: number }
export interface MovementWall { start: MapPoint; end: MapPoint; type?: string; open?: boolean }
export interface MovementGrid {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

interface TokenLattice extends MovementGrid {
  step: number;
}

export interface TokenDragRuler {
  points: readonly MapPoint[];
  totalDist: number;
  climbDist: number;
  markerId?: string;
  visibleToPlayers?: boolean;
}

const EPSILON = 0.001;
const distanceSquared = (a: MapPoint, b: MapPoint): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const sameMapPoint = (a: MapPoint, b: MapPoint): boolean => distanceSquared(a, b) <= EPSILON ** 2;

export function tokenLattice(grid: MovementGrid, sizeSquares: number): TokenLattice {
  const step = Math.min(1, sizeSquares);
  return {
    width: grid.width * step, height: grid.height * step, step,
    offsetX: grid.offsetX + grid.width * sizeSquares / 2,
    offsetY: grid.offsetY + grid.height * sizeSquares / 2,
  };
}

function latticeCell(point: MapPoint, lattice: TokenLattice) {
  return {
    x: Math.round((point.x - lattice.offsetX) / lattice.width),
    y: Math.round((point.y - lattice.offsetY) / lattice.height),
  };
}

function latticePoint(cell: MapPoint, lattice: TokenLattice): MapPoint {
  return { x: lattice.offsetX + cell.x * lattice.width, y: lattice.offsetY + cell.y * lattice.height };
}

export function snapTokenPoint(point: MapPoint, lattice: TokenLattice): MapPoint {
  return latticePoint(latticeCell(point, lattice), lattice);
}

/** Keep the existing one-cell centerline and use half the normal width for larger tokens. */
export function surfaceTokenCollisionRadius(grid: MovementGrid, sizeSquares = 1): number {
  return sizeSquares > 1 ? sizeSquares * (grid.width + grid.height) / 2 / 4 : 0;
}

function* gridSteps(from: MapPoint, to: MapPoint): Generator<MapPoint> {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const count = Math.max(Math.abs(dx), Math.abs(dy));
  let error = count / 2;
  let x = from.x;
  let y = from.y;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  for (let index = 0; index < count; index++) {
    if (horizontal) x += Math.sign(dx);
    else y += Math.sign(dy);
    error -= horizontal ? Math.abs(dy) : Math.abs(dx);
    // Resolve exact ties in world coordinates so reversing a pointer
    // segment visits the same grid cells in reverse order.
    if (error < 0 || (error === 0 && (horizontal ? dx : dy) < 0)) {
      if (horizontal) y += Math.sign(dy);
      else x += Math.sign(dx);
      error += count;
    }
    yield { x, y };
  }
}

export function movementWallBlocks(wall: MovementWall): boolean {
  return !wall.open || !['door', 'secret', 'pivotDoor', 'secretPivot', 'window'].includes(wall.type ?? 'wall');
}

export function pointSegmentDistanceSquared(point: MapPoint, start: MapPoint, end: MapPoint): number {
  const length = distanceSquared(start, end);
  if (length === 0) return distanceSquared(point, start);
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * (end.x - start.x) + (point.y - start.y) * (end.y - start.y)) / length));
  return distanceSquared(point, { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t });
}

export function segmentsIntersect(a: MapPoint, b: MapPoint, c: MapPoint, d: MapPoint): boolean {
  const orient = (p: MapPoint, q: MapPoint, r: MapPoint) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const touches = (p: MapPoint, q: MapPoint, r: MapPoint, cross: number) =>
    Math.abs(cross) < EPSILON && pointSegmentDistanceSquared(q, p, r) <= EPSILON ** 2;
  const abC = orient(a, b, c);
  const abD = orient(a, b, d);
  const cdA = orient(c, d, a);
  const cdB = orient(c, d, b);
  return touches(a, c, b, abC) || touches(a, d, b, abD) || touches(c, a, d, cdA) || touches(c, b, d, cdB)
    || ((abC > 0) !== (abD > 0) && (cdA > 0) !== (cdB > 0));
}

/** Swept circular footprint against the same segments used for ordinary token movement. */
export function tokenSweepBlocked(from: MapPoint, to: MapPoint, radius: number, walls: readonly MovementWall[]): boolean {
  if (sameMapPoint(from, to)) return false;
  return walls.some(({ start, end }) => {
    if (Math.max(from.x, to.x) + radius < Math.min(start.x, end.x)
      || Math.min(from.x, to.x) - radius > Math.max(start.x, end.x)
      || Math.max(from.y, to.y) + radius < Math.min(start.y, end.y)
      || Math.min(from.y, to.y) - radius > Math.max(start.y, end.y)) return false;
    if (segmentsIntersect(from, to, start, end)) return true;
    const initialClearance = pointSegmentDistanceSquared(from, start, end);
    const finalClearance = pointSegmentDistanceSquared(to, start, end);
    const clearance = Math.min(initialClearance, finalClearance,
      pointSegmentDistanceSquared(start, from, to), pointSegmentDistanceSquared(end, from, to));
    if (clearance + EPSILON >= radius ** 2) return false;
    // A token already overlapping a wall can move away from it.
    return clearance + EPSILON < initialClearance || finalClearance <= initialClearance + EPSILON;
  });
}

/** Walk the raster of this pointer segment until the first blocked step. */
export function traceGridDrag(
  start: MapPoint, target: MapPoint, lattice: TokenLattice,
  blocked: (from: MapPoint, to: MapPoint) => boolean,
  accept: (point: MapPoint) => void,
  cornerBlocked = blocked,
  fitStep?: (from: MapPoint, to: MapPoint, horizontal: boolean) => readonly [MapPoint, MapPoint] | undefined,
) {
  let from = start;
  let cell = latticeCell(start, lattice);
  for (const next of gridSteps(cell, latticeCell(target, lattice))) {
    let to = latticePoint(next, lattice);
    const horizontal = next.x !== cell.x;
    const vertical = next.y !== cell.y;
    if (blocked(from, to)) {
      const fitted = horizontal !== vertical ? fitStep?.(from, to, horizontal) : undefined;
      if (!fitted) break;
      const [alignment, destination] = fitted;
      if (!sameMapPoint(from, alignment)) accept(alignment);
      to = destination;
    }
    if (horizontal && vertical
      && (cornerBlocked(from, latticePoint({ x: next.x, y: cell.y }, lattice))
        || cornerBlocked(from, latticePoint({ x: cell.x, y: next.y }, lattice)))) break;
    accept(to);
    from = to;
    cell = next;
  }
}

/** Centre a squeezing token within the requested grid square if the usual snap hits a wall. */
export function traceSurfaceGridDrag(
  start: MapPoint, target: MapPoint, lattice: TokenLattice, radius: number,
  walls: readonly MovementWall[], accept: (point: MapPoint) => void,
) {
  const blocked = (from: MapPoint, to: MapPoint) => tokenSweepBlocked(from, to, radius, walls);
  traceGridDrag(start, target, lattice, blocked, accept, blocked, radius > 0 ? (from, to, horizontal) => {
    const axis = horizontal ? "y" : "x";
    // Stay strictly inside this lattice cell so drawing and rerouting keep the same cell index.
    const halfCell = (horizontal ? lattice.height : lattice.width) / 2 - 1e-7;
    const centre = to[axis];
    const clamp = (value: number) => Math.max(centre - halfCell, Math.min(centre + halfCell, value));
    const positions = new Set([clamp(from[axis]), clamp(target[axis]), centre - halfCell, centre + halfCell]);
    for (const position of positions) {
      if (Math.abs(position - centre) < 1e-7) continue;
      const aligned = { ...from, [axis]: position };
      const destination = { ...to, [axis]: position };
      if (blocked(from, aligned) || blocked(aligned, destination)) continue;
      return [aligned, destination];
    }
  } : undefined);
}

export function* dragSamples(from: MapPoint, to: MapPoint, maxStep: number): Generator<MapPoint> {
  const steps = Math.ceil(Math.sqrt(distanceSquared(from, to)) / maxStep);
  if (!Number.isFinite(steps)) return;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    yield { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
  }
}

/** Continue only along the local section of an existing tunnel. */
export function nextTunnelDragIndex(path: readonly MapPoint[], current: number, sample: MapPoint, radius: number): number | null {
  const center = path[current];
  if (!center) return null;
  let next = current;
  let distance = distanceSquared(sample, center);
  let clearance = distance;
  for (const index of [current - 1, current + 1]) {
    const point = path[index];
    if (!point) continue;
    clearance = Math.min(clearance, pointSegmentDistanceSquared(sample, point, center));
    const candidate = distanceSquared(sample, point);
    if (candidate < distance) {
      distance = candidate;
      next = index;
    }
  }
  return clearance <= radius ** 2 ? next : null;
}

export function tunnelSweepBlocked(
  from: MapPoint, to: MapPoint, centerLine: readonly MapPoint[], clearance: number, step: number,
): boolean {
  if (clearance < 0 || !centerLine.length) return true;
  const limit = (clearance + EPSILON) ** 2;
  for (const point of dragSamples(from, to, step)) {
    const inside = centerLine.some((end, i) => pointSegmentDistanceSquared(point, centerLine[i - 1] ?? end, end) <= limit);
    if (!inside) return true;
  }
  return false;
}

export class TokenDragRoute {
  readonly points: MapPoint[];

  constructor(origin: MapPoint) {
    this.points = [{ ...origin }];
  }

  get current(): MapPoint { return this.points[this.points.length - 1]!; }

  visit(point: MapPoint) {
    if (sameMapPoint(point, this.current)) return;
    while (this.points.length > 1) {
      const previous = this.points[this.points.length - 2]!;
      const direction = {
        x: previous.x - this.current.x,
        y: previous.y - this.current.y,
      };
      const move = { x: point.x - this.current.x, y: point.y - this.current.y };
      const length = Math.hypot(direction.x, direction.y);
      if (Math.abs(direction.x * move.y - direction.y * move.x) > EPSILON * length
          || direction.x * move.x + direction.y * move.y <= 0) break;
      this.points.pop();
      if (sameMapPoint(point, this.current)) return;
      if (Math.hypot(move.x, move.y) < length) break;
    }
    this.points.push(point);
  }

  measure(
    grid: MovementGrid, scale: number, lattice?: TokenLattice,
    terrain?: Record<string, boolean>, elevations?: Record<string, number>,
  ): TokenDragRuler {
    const tile = (point: MapPoint) => ({
      x: Math.floor((point.x - grid.offsetX) / grid.width + 1e-8),
      y: Math.floor((point.y - grid.offsetY) / grid.height + 1e-8),
    });
    const cell = lattice ? (point: MapPoint) => latticeCell(point, lattice) : tile;
    const origin = this.points[0]!;
    let previous = cell(origin);
    const startTile = tile(origin);
    let elevation = elevations?.[`${startTile.x},${startTile.y}`] ?? 0;
    let totalDist = 0;
    let climbDist = 0;
    let diagonals = 0;
    for (const point of this.points.slice(1)) {
      const current = cell(point);
      if (previous.x === current.x && previous.y === current.y) continue;
      const destination = tile(point);
      const key = `${destination.x},${destination.y}`;
      const diagonal = previous.x !== current.x && previous.y !== current.y;
      // Diagonal parity carries through turns and is recomputed when the route is shortened.
      const multiplier = diagonal && ++diagonals % 2 === 0 ? 2 : 1;
      totalDist += scale * (lattice?.step ?? 1) * multiplier * (terrain?.[key] ? 2 : 1);
      const nextElevation = elevations?.[key] ?? 0;
      climbDist += Math.abs(nextElevation - elevation);
      elevation = nextElevation;
      previous = current;
    }
    return { points: this.points.slice(), totalDist, climbDist };
  }
}
