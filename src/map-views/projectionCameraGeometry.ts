export interface CameraPoint { x: number; y: number }
export interface CameraSize { width: number; height: number }
export interface CameraTransform {
  panX: number;
  panY: number;
  scale: number;
  rotation: number;
}

export interface ProjectionCameraFrame extends CameraSize {
  center: CameraPoint;
  /** Rotation of the viewport in map coordinates. */
  rotation: number;
}

function rotate(point: CameraPoint, degrees: number): CameraPoint {
  const angle = degrees * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: cos * point.x - sin * point.y, y: sin * point.x + cos * point.y };
}

export function projectionCameraFrame(viewport: CameraSize, transform: CameraTransform): ProjectionCameraFrame {
  const { panX, panY, scale, rotation } = transform;
  return {
    center: rotate({ x: (viewport.width / 2 - panX) / scale, y: (viewport.height / 2 - panY) / scale }, -rotation),
    width: viewport.width / scale,
    height: viewport.height / scale,
    rotation: -rotation,
  };
}

export function pointInProjectionFrame(point: CameraPoint, frame: ProjectionCameraFrame): boolean {
  const local = rotate({ x: point.x - frame.center.x, y: point.y - frame.center.y }, -frame.rotation);
  return Math.abs(local.x) <= frame.width / 2 && Math.abs(local.y) <= frame.height / 2;
}

export function fitProjectionMap(viewport: CameraSize, map: CameraSize, rotation: number): number {
  const axis = rotate({ x: 1, y: 0 }, rotation);
  const x = Math.abs(axis.x);
  const y = Math.abs(axis.y);
  return Math.min(viewport.width / (map.width * x + map.height * y), viewport.height / (map.width * y + map.height * x));
}
