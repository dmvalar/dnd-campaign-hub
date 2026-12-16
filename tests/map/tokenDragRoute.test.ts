import { describe, expect, it } from "vitest";
import {
  TokenDragRoute, movementWallBlocks, nextTunnelDragIndex, surfaceTokenCollisionRadius, tokenLattice, tokenSweepBlocked,
  traceSurfaceGridDrag, tunnelSweepBlocked,
  type MapPoint, type MovementWall,
} from "../../src/map/tokenDragRoute";
import { beginTokenDragPreview } from "../../src/map/tokenDragPreview";
import { _flushMapSave, loadMapAnnotations, saveMapAnnotations } from "../../src/map/MapPersistence";
import { authoringFixture } from "../automation/fixture";

const grid = { width: 70, height: 70, offsetX: 0, offsetY: 0 };
const point = (x: number, y: number) => ({ x, y });
const wall = (x: number, y1: number, y2: number): MovementWall => ({ start: point(x, y1), end: point(x, y2) });

function drag(origin: MapPoint, walls: MovementWall[] = [], size = 1, radius = surfaceTokenCollisionRadius(grid, size)) {
  const route = new TokenDragRoute(origin);
  const lattice = tokenLattice(grid, size);
  return {
    route,
    move(target: MapPoint) {
      const blockers = walls.filter(movementWallBlocks);
      traceSurfaceGridDrag(route.current, target, lattice, radius, blockers, accepted => route.visit(accepted));
    },
    measure: () => route.measure(grid, 5, lattice),
  };
}

describe("token drag route", () => {
  it("lets a single-cell token squeeze along a winding passage smaller than its drawn diameter", () => {
    const walls = [
      { start: point(0, 21), end: point(154, 21) },
      { start: point(154, 21), end: point(154, 126) },
      { start: point(0, 49), end: point(126, 49) },
      { start: point(126, 49), end: point(126, 126) },
    ];
    const medium = drag(point(35, 35), walls);
    medium.move(point(140, 35));
    expect(medium.route.current).toEqual(point(105, 35));
    // A fast sweep through the inner corner must still stop.
    medium.move(point(105, 105));
    expect(medium.route.current).toEqual(point(105, 35));

    const straight = [walls[0]!, walls[2]!];
    const squashed = drag(point(35, 35), straight);
    squashed.move(point(105, 35));
    expect(squashed.measure()).toMatchObject({ points: [point(35, 35), point(105, 35)], totalDist: 5 });
    const wide = drag(point(0, 35), straight, 2);
    wide.move(point(70, 35));
    expect(wide.route.current).toEqual(point(0, 35));
  });

  it("follows a manually dragged detour around a wall and trims the route when retracing it", () => {
    const start = point(105, 35);
    const movement = drag(start, [wall(140, 0, 140)]);
    movement.move(point(175, 35));
    expect(movement.route.current).toEqual(start);
    movement.move(point(105, 175));
    movement.move(point(175, 175));
    movement.move(point(175, 35));
    expect(movement.measure()).toMatchObject({
      totalDist: 25,
      points: [start, point(105, 105), point(105, 175), point(175, 175), point(175, 105), point(175, 35)],
    });
    movement.move(point(175, 175));
    expect(movement.measure().totalDist).toBe(15);
    movement.move(point(105, 175));
    movement.move(start);
    expect(movement.measure()).toMatchObject({ points: [start], totalDist: 0 });
  });

  it("stops a fast drag in the last reachable square and rejects a diagonal with a blocked orthogonal step", () => {
    const movement = drag(point(35, 35), [wall(210, 0, 210)]);
    movement.move(point(525, 35));
    expect(movement.route.current).toEqual(point(175, 35));
    expect(movement.measure().totalDist).toBe(10);
    const corner = [wall(105, 25, 45)];
    expect(tokenSweepBlocked(point(35, 35), point(105, 105), 5, corner)).toBe(false);
    const smallFootprint = drag(point(35, 35), corner, 1, 5);
    smallFootprint.move(point(105, 105));
    expect(smallFootprint.route.current).toEqual(point(35, 35));
  });

  it("fits a large token in a one-square open doorway between its normal snap lines", () => {
    const door: MovementWall = { ...wall(210, 70, 140), type: "door", open: false };
    const corridor = [wall(210, 0, 70), door, wall(210, 140, 280)];
    const medium = drag(point(105, 105), corridor);
    medium.move(point(315, 105));
    expect(medium.route.current).toEqual(point(175, 105));
    const large = drag(point(70, 140), corridor, 2);
    large.move(point(350, 140));
    expect(large.route.current).toEqual(point(140, 140));
    door.open = true;
    medium.move(point(315, 105));
    expect(medium.route.current).toEqual(point(315, 105));
    const huge = drag(point(105, 105), corridor, 3);
    huge.move(point(385, 105));
    expect(huge.route.current).toEqual(point(105, 105));
    large.move(point(350, 140));
    expect(large.route.current).toEqual(point(350, 140));
    expect(large.route.points.find(p => p.x === 210)?.y).toBeCloseTo(105);
    expect(large.measure().totalDist).toBe(20);
  });

  it.each([2, 3, 4])("allows a %s-square token through half-width corridors and rejects narrower corridors", size => {
    const start = point(size * 35, size * 35 + 140);
    const end = point(start.x + 350, start.y);
    const passage = (width: number): MovementWall[] => [-1, 1].map(side => {
      const y = start.y + side * width / 2;
      return { start: point(0, y), end: point(700, y) };
    });
    const halfWidth = size * grid.width / 2;
    const fitted = drag(start, passage(halfWidth), size);
    fitted.move(end);
    expect(fitted.route.current).toEqual(end);
    expect(fitted.measure().totalDist).toBe(25);
    const tight = drag(start, passage(halfWidth - 2), size);
    tight.move(end);
    expect(tight.route.current).toEqual(start);
  });

  it("preserves diagonal parity across turns, reverses tied raster segments and ignores in-square jitter", () => {
    const diagonal = drag(point(35, 35));
    diagonal.move(point(105, 105));
    diagonal.move(point(175, 105));
    diagonal.move(point(245, 175));
    diagonal.move(point(252, 172));
    expect(diagonal.measure().totalDist).toBe(20);
    diagonal.move(point(175, 105));
    expect(diagonal.measure().totalDist).toBe(10);
    const tied = drag(point(35, 35));
    tied.move(point(175, 105));
    tied.move(point(35, 35));
    expect(tied.measure().totalDist).toBe(0);
    const tiny = drag(point(17.5, 17.5), [], 0.5);
    tiny.move(point(52.5, 17.5));
    expect(tiny.measure().totalDist).toBe(2.5);
  });

  it("limits traversal to the local section of a tunnel that bends back toward its entrance", () => {
    const path = [point(35, 35), point(35, 105), point(35, 175), point(105, 175), point(105, 105), point(105, 35)];
    expect(nextTunnelDragIndex(path, 0, point(105, 35), 52.5)).toBeNull();
    expect(nextTunnelDragIndex(path, 1, point(35, 163), 52.5)).toBe(2);
    expect(nextTunnelDragIndex(path, 2, point(90, 175), 52.5)).toBe(3);
    expect(tunnelSweepBlocked(path[1]!, path[3]!, path.slice(1, 4), 20, 8)).toBe(true);
    expect(tunnelSweepBlocked(path[1]!, path[2]!, path.slice(1, 4), 20, 8)).toBe(false);
    expect(tunnelSweepBlocked(point(35, 35), point(105, 105), [point(35, 35), point(105, 105)], 20, 8)).toBe(false);
  });

  it("counts a loop back to the start without mistaking it for retracing", () => {
    const origin = point(35, 35);
    const movement = drag(origin);
    for (const next of [point(105, 35), point(105, 105), point(35, 105), origin]) movement.move(next);
    expect(movement.route.current).toEqual(origin);
    expect(movement.measure().totalDist).toBe(20);
  });
});

describe("token drag preview persistence", () => {
  it("keeps pending saves at the committed position and rolls back attached effects on cancel", async () => {
    const f = await authoringFixture();
    const original = { id: "one", markerId: "token", position: point(35, 35), placedAt: 1 };
    const effect = { anchorMarkerId: original.id, origin: point(35, 35), end: point(70, 35) };
    const config = { mapId: "test-route", markers: [original], aoeEffects: [effect] };
    const el = { querySelector: () => null } as unknown as HTMLElement;
    saveMapAnnotations(f.plugin, config, el);
    const preview = beginTokenDragPreview(config, 0);
    preview.marker.position = point(105, 35);
    config.aoeEffects[0]!.origin = point(105, 35);
    expect((await loadMapAnnotations(f.plugin, config.mapId)).markers[0].position).toEqual(point(35, 35));
    await _flushMapSave(f.plugin, config.mapId);
    expect(await loadMapAnnotations(f.plugin, config.mapId)).toMatchObject({
      markers: [{ position: point(35, 35) }], aoeEffects: [{ origin: point(35, 35) }],
    });
    preview.finish(false);
    expect(config.markers).toEqual([original]);
    expect(config.aoeEffects).toEqual([effect]);
    const committed = beginTokenDragPreview(config, 0);
    committed.marker.position = point(175, 35);
    committed.finish(true);
    saveMapAnnotations(f.plugin, config, el);
    await _flushMapSave(f.plugin, config.mapId);
    expect((await loadMapAnnotations(f.plugin, config.mapId)).markers[0].position).toEqual(point(175, 35));
  });
});
