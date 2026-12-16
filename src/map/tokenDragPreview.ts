import type { MarkerReference, TunnelSegment } from "../marker/MarkerTypes";
import type { MapPoint } from "./tokenDragRoute";

interface AnchoredArea {
  anchorMarkerId?: string;
  origin: MapPoint;
  end: MapPoint;
}

interface DragMap {
  markers: MarkerReference[];
  aoeEffects?: AnchoredArea[];
  tunnels?: TunnelSegment[];
}

interface PreviewCopies {
  markers: Map<MarkerReference, MarkerReference>;
  aoeEffects: Map<AnchoredArea, AnchoredArea>;
  tunnels: Map<TunnelSegment, TunnelSegment>;
}

const activePreviews = new WeakMap<DragMap, PreviewCopies>();

function restoreCopies<T>(entries: T[], copies: Map<T, T>): T[] {
  return copies.size ? entries.map(entry => copies.get(entry) ?? entry) : entries;
}

/** Map saves and undo snapshots see the committed records during an active drag. */
export function withoutTokenDragPreview<T extends DragMap>(config: T): T {
  const copies = activePreviews.get(config);
  if (!copies) return config;
  return {
    ...config,
    markers: restoreCopies(config.markers, copies.markers),
    aoeEffects: config.aoeEffects && restoreCopies(config.aoeEffects, copies.aoeEffects),
    tunnels: config.tunnels && restoreCopies(config.tunnels, copies.tunnels),
  };
}

export function beginTokenDragPreview(config: DragMap, index: number) {
  const original = config.markers[index]!;
  const marker = structuredClone(original);
  const copies: PreviewCopies = { markers: new Map([[marker, original]]), aoeEffects: new Map(), tunnels: new Map() };
  activePreviews.set(config, copies);
  config.markers[index] = marker;
  for (const [i, area] of (config.aoeEffects ?? []).entries()) {
    if (!marker.id || area.anchorMarkerId !== marker.id) continue;
    const preview = structuredClone(area);
    config.aoeEffects![i] = preview;
    copies.aoeEffects.set(preview, area);
  }
  if (marker.elevation?.isBurrowing && marker.elevation.leaveTunnel) {
    const i = config.tunnels?.findIndex(tunnel => tunnel.creatorMarkerId === marker.id && tunnel.active) ?? -1;
    if (i !== -1) {
      const tunnel = config.tunnels![i]!;
      const preview = structuredClone(tunnel);
      config.tunnels![i] = preview;
      copies.tunnels.set(preview, tunnel);
    }
  }
  return {
    marker,
    finish(commit: boolean) {
      if (activePreviews.get(config) !== copies) return;
      if (!commit) {
        const restored = withoutTokenDragPreview(config);
        config.markers = restored.markers;
        config.aoeEffects = restored.aoeEffects;
        config.tunnels = restored.tunnels;
      }
      activePreviews.delete(config);
    },
  };
}
