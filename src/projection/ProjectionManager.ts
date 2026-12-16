/**
 * ProjectionManager — orchestrates the "Project to Monitor" workflow.
 *
 * Manages the lifecycle of one or more projected player views, each
 * pinned to a different monitor:
 * - Opens a popout window positioned on a chosen monitor
 * - Auto-fullscreens and applies per-monitor calibration
 * - Supports seamless map transitions via `swapMapOnScreen()`
 * - Persists per-monitor calibration so setup is one-time
 * - Multiple maps can be projected to different monitors simultaneously
 */

import { Notice, WorkspaceLeaf } from 'obsidian';
import type DndCampaignHubPlugin from '../main';
import type { PlayerMapView } from '../map-views/PlayerMapView';
import { PLAYER_MAP_VIEW_TYPE, COMBAT_PLAYER_VIEW_TYPE, COMBAT_AWARDS_VIEW_TYPE, PURSUIT_PLAYER_VIEW_TYPE, HANDOUT_PROJECTION_VIEW_TYPE } from '../constants';
import type { ProjectionTarget, TabletopCalibration } from '../types';
import type { CombatState } from '../combat/types';
import { enumerateScreens, screenKey, type ScreenInfo } from '../utils/ScreenEnumeration';
import { queryPhysicalMonitorSizes, matchScreenToPhysical } from '../utils/MonitorPhysicalSize';
import { getImageSourceLabel, normalizeImageSource } from './imageSource';
import type { HandoutContentType, HandoutProjectionState } from './types';

// ── Types ──────────────────────────────────────────────────────────────

/** Projection mode: 'battle' = auto-calibrated grid-scale, 'free' = user-controlled pan/zoom. */
export type ProjectionMode = 'battle' | 'free';

/** What is being projected: a battle map, combat tracker, or pursuit player view. */
export type ProjectionContentType = 'map' | 'combat' | 'combat-awards' | 'pursuit';

export interface ProjectionState {
  /** The player view leaf currently being projected. */
  leaf: WorkspaceLeaf;
  /** The screen this projection is targeting. */
  screen: ScreenInfo;
  /** The mapId currently displayed (empty string for combat projections). */
  mapId: string;
  /** Projection mode. */
  mode: ProjectionMode;
  /** What kind of content is projected. */
  contentType: ProjectionContentType;
  /** Reapply map-specific framing after a temporary view transition. */
  onReady?: () => void;
}

export interface MapCameraTarget {
  key: string;
  label: string;
  view: PlayerMapView;
  mode: ProjectionMode;
  screenKey?: string;
}

// ── Class ──────────────────────────────────────────────────────────────

export class ProjectionManager {
  private plugin: DndCampaignHubPlugin;

  /** All currently active projections, keyed by screenKey. */
  activeProjections: Map<string, ProjectionState> = new Map();

  /** Tracks temporary handouts, including those on managed screens. */
  private handoutLeaves: Map<string, WorkspaceLeaf> = new Map();

  /** A return state belongs to a particular leaf, never just a monitor. */
  private handoutReturnStates: Map<string, { leaf: WorkspaceLeaf; type: string; state?: Record<string, unknown> }> = new Map();

  /** Listeners notified whenever projection state changes. */
  private _changeCallbacks: Set<() => void> = new Set();

  /** Periodic health-check timer that prunes dead projections. */
  private _healthCheckInterval: ReturnType<typeof setInterval> | null = null;

  /** Serialize view transitions on each screen, including crossfade awaits. */
  private screenOperations = new Map<string, Promise<void>>();
  private mapCameras = new Map<string, ReturnType<PlayerMapView['getCameraState']>>();
  private previewCameraKeys = new WeakMap<PlayerMapView, string>();
  private previewCameraCount = 0;
  private destroyed = false;

  private runOnScreen(sKey: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.screenOperations.get(sKey) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => {
      if (!this.destroyed) return operation();
    });
    this.screenOperations.set(sKey, next);
    void next.finally(() => {
      if (this.screenOperations.get(sKey) === next) this.screenOperations.delete(sKey);
    }).catch(() => {});
    return next;
  }

  /**
   * Compat getter — returns the first live projection, or null.
   * Prefer iterating `activeProjections` directly when possible.
   */
  get activeProjection(): ProjectionState | null {
    this.pruneDeadProjections();
    for (const proj of this.activeProjections.values()) {
      return proj;
    }
    return null;
  }

  constructor(plugin: DndCampaignHubPlugin) {
    this.plugin = plugin;
    this._healthCheckInterval = setInterval(() => this._healthCheck(), 3000);
  }

  // ── Change notification ─────────────────────────────────────

  /**
   * Register a callback invoked whenever projection state changes.
   * Returns an unsubscribe function.
   */
  onChange(cb: () => void): () => void {
    this._changeCallbacks.add(cb);
    return () => { this._changeCallbacks.delete(cb); };
  }

  /** Notify all listeners of a projection state change. */
  private _notifyChange(): void {
    for (const cb of this._changeCallbacks) {
      try { cb(); } catch (e) { console.error('ProjectionManager onChange error:', e); }
    }
  }

  /** Periodic health check — prune dead leaves and notify if state changed. */
  private _healthCheck(): void {
    const sizeBefore = this.activeProjections.size + this.handoutLeaves.size;
    this.pruneDeadProjections();
    if (this.activeProjections.size + this.handoutLeaves.size !== sizeBefore) {
      this._notifyChange();
    }
  }

  /** Clean up timers and listeners. Call from plugin.onunload(). */
  destroy(): void {
    this.destroyed = true;
    if (this._healthCheckInterval) {
      clearInterval(this._healthCheckInterval);
      this._healthCheckInterval = null;
    }
    for (const [, leaf] of this.handoutLeaves) {
      try { leaf.detach(); } catch { /* already gone */ }
    }
    this.handoutLeaves.clear();
    this.handoutReturnStates.clear();
    this._changeCallbacks.clear();
  }

  // ── Crossfade Utility ───────────────────────────────────────

  /**
   * Smoothly crossfade (fade-to-black-then-fade-in) from the current view
   * to a new view type on the given leaf. The overlay is attached to
   * the leaf's containerEl so it survives the view swap.
   */
  async crossfadeOnLeaf(
    leaf: WorkspaceLeaf,
    viewType: string,
    viewState?: Record<string, any>,
  ): Promise<void> {
    if (this.destroyed) return;
    const container: HTMLElement | null = (leaf as any).containerEl ?? null;
    if (!container?.isConnected) {
      await leaf.setViewState({ type: viewType, active: true, state: viewState });
      return;
    }
    if (getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
    }

    const doc = container.ownerDocument ?? document;

    // Create fade overlay on the leaf container (persists across view swap)
    const fade = doc.createElement('div');
    fade.className = 'dnd-projection-crossfade';
    container.appendChild(fade);
    void fade.offsetWidth; // force reflow
    fade.classList.add('active'); // fade to black

    // Wait for fade-out to finish
    await new Promise<void>(r => setTimeout(r, 450));
    if (this.destroyed) { fade.remove(); return; }

    // Swap view state while screen is black
    await leaf.setViewState({ type: viewType, active: true, state: viewState });

    // Brief delay for the new view to initialise DOM
    await new Promise<void>(r => setTimeout(r, 150));

    // Re-hide chrome in the popout (new view may have reset styles)
    const win = container.ownerDocument?.defaultView;
    if (win && win !== window) {
      this.hidePopoutChrome(win);
    }

    // Fade in
    fade.classList.remove('active');
    setTimeout(() => { try { fade.remove(); } catch { /* overlay already gone */ } }, 600);
  }

  /** Find the first projection matching a given content type. */
  getProjectionByContentType(type: ProjectionContentType): { screenKey: string; state: ProjectionState } | null {
    this.pruneDeadProjections();
    for (const [sKey, proj] of this.activeProjections) {
      if (proj.contentType === type) return { screenKey: sKey, state: proj };
    }
    return null;
  }

  // ── Public API ────────────────────────────────────────────────────

  project(mapId: string, mapConfig: any, imageResourcePath: string, screen: ScreenInfo,
    mode: ProjectionMode = 'battle', onReady?: () => void): Promise<void> {
    return this.runOnScreen(screenKey(screen), () =>
      this.projectImpl(mapId, mapConfig, imageResourcePath, screen, mode, onReady));
  }

  getMapCameraTargets(mapId: string): MapCameraTarget[] {
    const targets: MapCameraTarget[] = [];
    const managedViews = new Set<WorkspaceLeaf>();
    for (const projection of this.getLiveProjections()) {
      managedViews.add(projection.leaf);
      const key = screenKey(projection.screen);
      const view = projection.leaf.view as PlayerMapView;
      if (projection.contentType !== 'map' || projection.mapId !== mapId || this.handoutLeaves.has(key)
          || view.getMapId?.() !== mapId) continue;
      targets.push({ key, screenKey: key, label: projection.screen.label, mode: projection.mode, view });
    }
    for (const view of this.plugin._playerMapViews ?? []) {
      if (managedViews.has(view.leaf) || view.getMapId() !== mapId) continue;
      let key = this.previewCameraKeys.get(view);
      if (!key) {
        key = `preview-${++this.previewCameraCount}`;
        this.previewCameraKeys.set(view, key);
      }
      targets.push({ key, label: `Player View ${key.slice('preview-'.length)}`, mode: 'free', view });
    }
    return targets;
  }

  setMapProjectionMode(sKey: string, mapId: string, mode: ProjectionMode): Promise<void> {
    return this.runOnScreen(sKey, async () => {
      const target = this.getMapCameraTargets(mapId).find(entry => entry.screenKey === sKey);
      const projection = this.activeProjections.get(sKey);
      if (!target || !projection || target.mode === mode) return;
      if (mode === 'battle') await this.ensureCalibration(projection.screen);
      if (this.destroyed || this.activeProjections.get(sKey) !== projection || projection.leaf.view !== target.view
          || this.handoutLeaves.has(sKey)) return;
      projection.mode = mode;
      const scale = mode === 'battle' ? this.getCalibrationScale(projection.screen, target.view.getMapConfig()) : null;
      target.view.setProjectionCameraMode(mode, scale);
      this._notifyChange();
    });
  }

  async saveMapCameraCalibration(sKey: string, mapId: string, calibration: TabletopCalibration) {
    const projection = this.activeProjections.get(sKey);
    if (!projection) return;
    await this.saveCalibrationForScreen(projection.screen, calibration);
    const target = this.getMapCameraTargets(mapId).find(entry => entry.screenKey === sKey && entry.mode === 'battle');
    if (!target) return;
    target.view.setProjectionCameraMode('battle', this.getCalibrationScale(projection.screen, target.view.getMapConfig()));
  }

  private rememberMapCamera(sKey: string) {
    const current = this.activeProjections.get(sKey);
    if (!current || current.contentType !== 'map') return;
    const view = current.leaf.view as PlayerMapView;
    const camera = view.getMapId?.() === current.mapId ? view.getCameraBookmark?.() : undefined;
    const covered = this.handoutReturnStates.get(sKey)?.state?.camera as typeof camera;
    const saved = camera ?? covered;
    if (saved) this.mapCameras.set(JSON.stringify([sKey, current.mapId]), saved);
  }

  projectCombatView(screen: ScreenInfo): Promise<void> {
    return this.runOnScreen(screenKey(screen), () => this.projectCombatViewImpl(screen));
  }

  projectCombatAwardsView(screen: ScreenInfo, combatState: CombatState): Promise<void> {
    return this.runOnScreen(screenKey(screen), () => this.projectCombatAwardsViewImpl(screen, combatState));
  }

  projectPursuitView(screen: ScreenInfo): Promise<void> {
    return this.runOnScreen(screenKey(screen), () => this.projectPursuitViewImpl(screen));
  }

  projectHandout(filePath: string, contentType: HandoutContentType, screen: ScreenInfo): Promise<void> {
    return this.runOnScreen(screenKey(screen), () => this.projectHandoutImpl({ filePath, contentType }, screen));
  }

  async projectImageSource(source: string, label: string, screen: ScreenInfo): Promise<void> {
    const imageSource = normalizeImageSource(source);
    if (!imageSource) throw new Error('Unsupported image source');
    const handoutState: HandoutProjectionState = {
      filePath: '',
      contentType: 'image',
      imageSource,
      label: getImageSourceLabel(label),
    };
    return this.runOnScreen(screenKey(screen), () => this.projectHandoutImpl(handoutState, screen));
  }

  stopHandout(sKey: string): Promise<void> {
    return this.runOnScreen(sKey, () => this.stopHandoutImpl(sKey));
  }

  swapMapOnScreen(sKey: string, mapId: string, mapConfig: any, imageResourcePath: string): Promise<void> {
    return this.runOnScreen(sKey, () => this.swapMapOnScreenImpl(sKey, mapId, mapConfig, imageResourcePath));
  }

  stopProjectionOnScreen(sKey: string): Promise<void> {
    return this.runOnScreen(sKey, () => this.stopProjectionOnScreenImpl(sKey));
  }

  /**
   * Project a map to a specific screen.
   *
   * @param mode  'battle' = auto-calibrate grid to 32 mm minis, auto-orient.
   *              'free'   = user controls pan/zoom via View Mode, no auto-calibration.
   */
  private async projectImpl(
    mapId: string,
    mapConfig: any,
    imageResourcePath: string,
    screen: ScreenInfo,
    mode: ProjectionMode = 'battle',
    onReady?: () => void,
  ): Promise<void> {
    const sKey = screenKey(screen);
    this.pruneDeadProjections();

    const spm = this.plugin.sessionProjectionManager;
    const isManaged = !!(spm?.isActive() && spm.isManagedScreen(sKey));

    let reusableLeaf: WorkspaceLeaf | null = null;

    // ── Reuse existing map projection on the SAME screen ───────────
    const existing = this.activeProjections.get(sKey);
    this.rememberMapCamera(sKey);
    const rememberedCamera = this.mapCameras.get(JSON.stringify([sKey, mapId]));
    if (existing && this.isProjectionAliveOnScreen(sKey)) {
      if (existing.contentType === 'map') {
        // Existing map → use seamless swap (fade-to-black + swap image)
        const pv = existing.leaf.view as PlayerMapView | undefined;
        if (pv && typeof pv.swapMap === 'function') {
          const projection: ProjectionState = { ...existing, mapId, mode, contentType: 'map', onReady };
          this.activeProjections.set(sKey, projection);

          if (mode === 'battle') {
            await this.ensureCalibration(screen);
          }
          if (this.destroyed) return;
          // swapMap updates its identity after its fade-out. Keep subsequent
          // handouts queued until that state is installed and framing finishes.
          await new Promise<void>((resolve, reject) => {
            pv.swapMap(mapId, mapConfig, imageResourcePath, (fadeIn) => {
              const finish = () => {
                try {
                  if (!this.destroyed && this.activeProjections.get(sKey) === projection
                      && existing.leaf.view === pv) onReady?.();
                } catch (error) {
                  reject(error);
                } finally {
                  try { fadeIn(); resolve(); } catch (error) { reject(error); }
                }
              };
              try {
                if (this.destroyed || existing.leaf.view !== pv) { finish(); return; }
                if (rememberedCamera && typeof pv.restoreCamera === 'function') {
                  pv.restoreCamera(rememberedCamera, mode, mode === 'battle' ? this.getCalibrationScale(screen, mapConfig) : null);
                  finish();
                } else if (mode === 'battle') {
                  const hasCalibration = this.applyCalibration(pv, screen, mapConfig);
                  this.autoOrientAndFit(pv, screen, !hasCalibration, finish, () =>
                    !this.destroyed && this.activeProjections.get(sKey) === projection && existing.leaf.view === pv);
                } else {
                  pv.setProjectionCameraMode?.('free', null);
                  this.fitNewFreeCamera(pv, projection);
                  finish();
                }
              } catch (error) {
                try { fadeIn(); } catch { /* preserve the transition failure */ }
                reject(error);
              }
            });
          });

          if (this.destroyed) return;
          this.clearHandoutTracking(sKey);
          this._notifyChange();
          new Notice(`Projection updated — ${mapConfig.name || mapId}`);
          return;
        }
      }
      // Non-map projection → reuse its popout leaf and crossfade into the map view.
      reusableLeaf = existing.leaf;
    }

    // ── Open a fresh popout window (or reuse managed session leaf) ──
    const managedLeaf = isManaged ? spm!.getManagedLeaf(sKey) : null;

    reusableLeaf ??= this.handoutLeaves.get(sKey) ?? null;
    const popoutLeaf = managedLeaf ?? reusableLeaf ?? this.plugin.app.workspace.openPopoutLeaf({
      size: { width: screen.width, height: screen.height },
    });

    // Crossfade when replacing visible content; direct set for fresh popouts.
    if (isManaged || reusableLeaf) {
      await this.crossfadeOnLeaf(popoutLeaf, PLAYER_MAP_VIEW_TYPE, {
        mapId, mapConfig, imageResourcePath, projectionMode: mode,
      });
    } else {
      await popoutLeaf.setViewState({
        type: PLAYER_MAP_VIEW_TYPE,
        active: true,
        state: { mapId, mapConfig, imageResourcePath, projectionMode: mode },
      });
    }

    if (this.destroyed) return;
    this.clearHandoutTracking(sKey);
    const projection: ProjectionState = { leaf: popoutLeaf, screen, mapId, mode, contentType: 'map', onReady };
    this.activeProjections.set(sKey, projection);
    const initialView = popoutLeaf.view as PlayerMapView;
    if (rememberedCamera) {
      initialView.restoreCamera?.(rememberedCamera, mode, mode === 'battle' ? this.getCalibrationScale(screen, mapConfig) : null);
    }
    const initialCameraVersion = initialView.getCameraCommandVersion?.();

    if (spm?.isActive()) spm.setScreenStatus(sKey, 'map');

    this.plugin.settings.lastProjectionScreenKey = sKey;
    await this.plugin.saveSettings();

    // Position + fullscreen after a short delay (skip for managed leaves — already positioned)
    setTimeout(async () => {
      if (this.destroyed || this.activeProjections.get(sKey) !== projection || this.handoutLeaves.has(sKey)) return;
      if (!managedLeaf) {
        await this.positionAndFullscreen(popoutLeaf, screen);
      }

      const current = this.activeProjections.get(sKey);
      if (this.destroyed || current !== projection || this.handoutLeaves.has(sKey)
          || popoutLeaf.getViewState().type !== PLAYER_MAP_VIEW_TYPE) return;
      const pv = popoutLeaf.view as PlayerMapView | undefined;
      if (pv === initialView) {
        if (projection.mode === 'battle') {
          await this.ensureCalibration(screen);
          if (this.destroyed || this.activeProjections.get(sKey) !== current || popoutLeaf.view !== pv
              || this.handoutLeaves.has(sKey)) return;
          const finish = () => {
            if (this.destroyed || this.activeProjections.get(sKey) !== current || popoutLeaf.view !== pv
                || this.handoutLeaves.has(sKey)) return;
            onReady?.();
            if (typeof (pv as any).fadeInInitial === 'function') {
              (pv as any).fadeInInitial();
            }
          };
          if (projection.mode !== 'battle') { finish(); return; }
          const userMoved = pv.getCameraCommandVersion?.() !== initialCameraVersion;
          const hasCalibration = this.applyCalibration(pv, screen, mapConfig);
          if (rememberedCamera || userMoved) finish();
          else this.autoOrientAndFit(pv, screen, !hasCalibration, finish, () => !this.destroyed
            && this.activeProjections.get(sKey) === current && popoutLeaf.view === pv
            && !this.handoutLeaves.has(sKey) && projection.mode === 'battle');
        } else {
          if (!rememberedCamera && pv.getCameraCommandVersion?.() === initialCameraVersion) this.fitNewFreeCamera(pv, projection);
          onReady?.();
          if (typeof (pv as any).fadeInInitial === 'function') {
            (pv as any).fadeInInitial();
          }
        }
      }
    }, 300);

    this._notifyChange();
    new Notice(`Projecting to ${screen.label} (${mode === 'battle' ? 'Battle' : 'Free'})`);
  }

  /**
   * Project the Combat Tracker player view to a specific screen.
   * Uses crossfade on managed screens for smooth transitions.
   */
  private async projectCombatViewImpl(screen: ScreenInfo): Promise<void> {
    const sKey = screenKey(screen);
    this.pruneDeadProjections();
    this.rememberMapCamera(sKey);
    const spm = this.plugin.sessionProjectionManager;
    const isManaged = !!(spm?.isActive() && spm.isManagedScreen(sKey));
    const managedLeaf = isManaged ? spm!.getManagedLeaf(sKey) : null;

    // Remove existing projection on this screen without intermediate idle
    const existing = this.activeProjections.get(sKey);
    const reusableLeaf = existing?.leaf ?? this.handoutLeaves.get(sKey) ?? null;
    const popoutLeaf = managedLeaf ?? reusableLeaf ?? this.plugin.app.workspace.openPopoutLeaf({
      size: { width: screen.width, height: screen.height },
    });

    if (isManaged || reusableLeaf) {
      await this.crossfadeOnLeaf(popoutLeaf, COMBAT_PLAYER_VIEW_TYPE);
    } else {
      await popoutLeaf.setViewState({ type: COMBAT_PLAYER_VIEW_TYPE, active: true });
    }

    if (this.destroyed) return;
    this.clearHandoutTracking(sKey);
    this.activeProjections.set(sKey, {
      leaf: popoutLeaf,
      screen,
      mapId: '',
      mode: 'free',
      contentType: 'combat',
    });

    if (spm?.isActive()) spm.setScreenStatus(sKey, 'combat');

    if (!managedLeaf) {
      setTimeout(async () => {
        if (!this.destroyed && this.activeProjections.get(sKey)?.leaf === popoutLeaf) {
          await this.positionAndFullscreen(popoutLeaf, screen);
        }
      }, 300);
    }

    this._notifyChange();
    new Notice(`⚔️ Combat view projected to ${screen.label}`);
  }

  /**
   * Project the end-of-combat awards screen to a specific screen.
   * The finished combat state is passed into the view so it survives after combat ends.
   */
  private async projectCombatAwardsViewImpl(screen: ScreenInfo, combatState: CombatState): Promise<void> {
    const sKey = screenKey(screen);
    this.pruneDeadProjections();
    this.rememberMapCamera(sKey);
    const spm = this.plugin.sessionProjectionManager;
    const isManaged = !!(spm?.isActive() && spm.isManagedScreen(sKey));
    const managedLeaf = isManaged ? spm!.getManagedLeaf(sKey) : null;
    const viewState = { combatState };

    const existing = this.activeProjections.get(sKey);
    const reusableLeaf = existing?.leaf ?? this.handoutLeaves.get(sKey) ?? null;
    const popoutLeaf = managedLeaf ?? reusableLeaf ?? this.plugin.app.workspace.openPopoutLeaf({
      size: { width: screen.width, height: screen.height },
    });

    if (isManaged || reusableLeaf) {
      await this.crossfadeOnLeaf(popoutLeaf, COMBAT_AWARDS_VIEW_TYPE, viewState);
    } else {
      await popoutLeaf.setViewState({ type: COMBAT_AWARDS_VIEW_TYPE, active: true, state: viewState });
    }

    if (this.destroyed) return;
    this.clearHandoutTracking(sKey);
    this.activeProjections.set(sKey, {
      leaf: popoutLeaf,
      screen,
      mapId: '',
      mode: 'free',
      contentType: 'combat-awards',
    });

    if (spm?.isActive()) spm.setScreenStatus(sKey, 'combat-awards');

    if (!managedLeaf) {
      setTimeout(async () => {
        if (!this.destroyed && this.activeProjections.get(sKey)?.leaf === popoutLeaf) {
          await this.positionAndFullscreen(popoutLeaf, screen);
        }
      }, 300);
    }

    this._notifyChange();
    new Notice(`Combat awards projected to ${screen.label}`);
  }

  /**
   * Project a handout (image, note, or PDF) onto a screen.
   * On managed screens, overlays on top of primary content.
   * On unmanaged screens, reuses an existing projection leaf when possible.
   */
  private async projectHandoutImpl(
    handoutState: HandoutProjectionState,
    screen: ScreenInfo,
  ): Promise<void> {
    const sKey = screenKey(screen);
    const spm = this.plugin.sessionProjectionManager;
    const isManaged = !!(spm?.isActive() && spm.isManagedScreen(sKey));

    this.pruneDeadProjections();
    const existingProjection = this.activeProjections.get(sKey);
    const managedLeaf = isManaged ? spm!.getManagedLeaf(sKey) : null;
    if (isManaged && (!managedLeaf || !this.isLeafAlive(managedLeaf))) {
      this.clearHandoutTracking(sKey);
      new Notice('Managed screen not available');
      return;
    }
    const existingLeaf = this.handoutLeaves.get(sKey);
    const reusableLeaf = managedLeaf ?? existingProjection?.leaf ?? existingLeaf;
    const leaf = reusableLeaf ?? this.plugin.app.workspace.openPopoutLeaf({
      size: { width: screen.width, height: screen.height },
    });

    // Only primary content can be a return destination. A standalone handout
    // must not capture the previous handout when another file is projected.
    if (existingProjection?.leaf === leaf && !this.handoutReturnStates.has(sKey)) {
      const current = leaf.getViewState();
      if (current.type !== HANDOUT_PROJECTION_VIEW_TYPE) {
        this.handoutReturnStates.set(sKey, {
          leaf, type: current.type,
          state: current.state as Record<string, unknown> | undefined,
        });
      }
    }
    if (reusableLeaf) {
      await this.crossfadeOnLeaf(leaf, HANDOUT_PROJECTION_VIEW_TYPE, { ...handoutState });
    } else {
      await leaf.setViewState({ type: HANDOUT_PROJECTION_VIEW_TYPE, active: true, state: { ...handoutState } });
      setTimeout(() => {
        if (!this.destroyed && this.handoutLeaves.get(sKey) === leaf && this.isLeafAlive(leaf)) {
          void this.positionAndFullscreen(leaf, screen);
        }
      }, 300);
    }
    if (this.destroyed) return;
    this.handoutLeaves.set(sKey, leaf);
    if (isManaged) spm!.setHandoutStatus(sKey, handoutState);

    this._notifyChange();
    const label = handoutState.label ?? handoutState.filePath.split('/').pop();
    new Notice(`Projecting: ${label}`);
  }

  /**
   * Stop a handout on a specific screen, reverting to primary content or idle.
   */
  private async stopHandoutImpl(sKey: string): Promise<void> {
    this.pruneDeadProjections();
    const spm = this.plugin.sessionProjectionManager;
    const isManaged = !!(spm?.isActive() && spm.isManagedScreen(sKey));
    const leaf = this.handoutLeaves.get(sKey);
    const primaryProj = this.activeProjections.get(sKey);
    const returnState = this.handoutReturnStates.get(sKey);

    // A screen may have been repurposed or reopened since this handout.
    // Restore only the saved state on the very same leaf that it replaced.
    if (leaf && leaf.getViewState().type === HANDOUT_PROJECTION_VIEW_TYPE) {
      if (returnState?.leaf === leaf && primaryProj?.leaf === leaf
          && (!isManaged || spm!.getManagedLeaf(sKey) === leaf)) {
        await this.crossfadeOnLeaf(leaf, returnState.type, returnState.state);
        if (this.destroyed) return;
        this.clearHandoutTracking(sKey);
        if (returnState.type === PLAYER_MAP_VIEW_TYPE) {
          const view = leaf.view as PlayerMapView;
          view.onMapReady(() => {
            if (!this.destroyed && this.activeProjections.get(sKey) === primaryProj
                && leaf.view === view && !this.handoutLeaves.has(sKey)) {
              try { primaryProj.onReady?.(); } finally { view.fadeInInitial(); }
            }
          });
        }
      } else if (isManaged && spm!.getManagedLeaf(sKey) === leaf && !primaryProj) {
        await spm!.transitionToIdle(sKey);
      } else if (!isManaged && (!primaryProj || primaryProj.leaf !== leaf)) {
        try { leaf.detach(); } catch { /* already gone */ }
      }
    }
    this.clearHandoutTracking(sKey);

    this._notifyChange();
    new Notice('Handout stopped');
  }

  /**
   * Check if a screen has an active handout.
   */
  hasActiveHandout(sKey: string): boolean {
    this.pruneDeadProjections();
    const spm = this.plugin.sessionProjectionManager;
    if (spm?.isActive() && spm.isManagedScreen(sKey)) {
      return spm.hasActiveHandout(sKey);
    }
    return this.handoutLeaves.has(sKey);
  }

  /**
   * Find the screenKey whose handout leaf matches the given leaf.
   * Used by HandoutProjectionView to identify itself on file deletion.
   */
  findHandoutScreenKeyForLeaf(leaf: WorkspaceLeaf): string | null {
    this.pruneDeadProjections();
    // Check unmanaged handout leaves first
    for (const [sKey, hLeaf] of this.handoutLeaves) {
      if (hLeaf === leaf) return sKey;
    }
    // Check managed screens via SessionProjectionManager
    const spm = this.plugin.sessionProjectionManager;
    if (spm?.isActive()) {
      for (const state of spm.getAllScreenStates()) {
        if (state.activeHandout) {
          const managedLeaf = spm.getManagedLeaf(state.config.screenKey);
          if (managedLeaf === leaf) return state.config.screenKey;
        }
      }
    }
    return null;
  }

  /**
   * Project the Pursuit / Chase player view to a specific screen.
   * Uses crossfade on managed screens for smooth transitions.
   */
  private async projectPursuitViewImpl(screen: ScreenInfo): Promise<void> {
    const sKey = screenKey(screen);
    this.pruneDeadProjections();
    this.rememberMapCamera(sKey);
    const spm = this.plugin.sessionProjectionManager;
    const isManaged = !!(spm?.isActive() && spm.isManagedScreen(sKey));
    const managedLeaf = isManaged ? spm!.getManagedLeaf(sKey) : null;

    // Remove existing projection without intermediate idle
    const existing = this.activeProjections.get(sKey);
    const reusableLeaf = existing?.leaf ?? this.handoutLeaves.get(sKey) ?? null;
    const popoutLeaf = managedLeaf ?? reusableLeaf ?? this.plugin.app.workspace.openPopoutLeaf({
      size: { width: screen.width, height: screen.height },
    });

    if (isManaged || reusableLeaf) {
      await this.crossfadeOnLeaf(popoutLeaf, PURSUIT_PLAYER_VIEW_TYPE);
    } else {
      await popoutLeaf.setViewState({ type: PURSUIT_PLAYER_VIEW_TYPE, active: true });
    }

    if (this.destroyed) return;
    this.clearHandoutTracking(sKey);
    this.activeProjections.set(sKey, {
      leaf: popoutLeaf,
      screen,
      mapId: '',
      mode: 'free',
      contentType: 'pursuit',
    });

    if (spm?.isActive()) spm.setScreenStatus(sKey, 'pursuit');

    if (!managedLeaf) {
      setTimeout(async () => {
        if (!this.destroyed && this.activeProjections.get(sKey)?.leaf === popoutLeaf) {
          await this.positionAndFullscreen(popoutLeaf, screen);
        }
      }, 300);
    }

    this._notifyChange();
    new Notice(`🏃 Pursuit view projected to ${screen.label}`);
  }

  /**
   * Swap the map on a specific projection identified by its screenKey.
   * Preserves the existing projection mode.
   * No-ops if no projection exists for that screen.
   */
  private async swapMapOnScreenImpl(
    sKey: string,
    mapId: string,
    mapConfig: any,
    imageResourcePath: string,
  ): Promise<void> {
    const proj = this.activeProjections.get(sKey);
    if (!proj || !this.isProjectionAliveOnScreen(sKey)) return;

    await this.projectImpl(mapId, mapConfig, imageResourcePath, proj.screen, proj.mode);
  }

  /**
   * @deprecated Use swapMapOnScreen(). Swap map on the first active projection.
   */
  async swapMap(mapId: string, mapConfig: any, imageResourcePath: string): Promise<void> {
    this.pruneDeadProjections();
    const first = this.activeProjections.keys().next().value;
    if (first) await this.swapMapOnScreen(first, mapId, mapConfig, imageResourcePath);
  }

  /**
   * Stop a specific projection by screenKey.
   * Managed screens get a smooth crossfade back to idle;
   * non-managed screens are detached.
   */
  private async stopProjectionOnScreenImpl(sKey: string): Promise<void> {
    this.pruneDeadProjections();
    this.rememberMapCamera(sKey);
    const proj = this.activeProjections.get(sKey);
    const handoutLeaf = this.handoutLeaves.get(sKey);
    const spm = this.plugin.sessionProjectionManager;
    if (spm?.isActive() && spm.isManagedScreen(sKey)) {
      await spm.transitionToIdle(sKey);
    } else {
      const leaves = new Set([proj?.leaf, handoutLeaf]);
      for (const leaf of leaves) {
        try { leaf?.detach(); } catch { /* leaf may already be gone */ }
      }
    }
    this.activeProjections.delete(sKey);
    this.clearHandoutTracking(sKey);
    this._notifyChange();
    if (proj) new Notice(`Projection stopped — ${proj.screen.label}`);
  }

  /** Stop all projections, including standalone handouts and pending transitions. */
  async stopAllProjections(): Promise<void> {
    const keys = new Set([
      ...this.activeProjections.keys(), ...this.handoutLeaves.keys(), ...this.screenOperations.keys(),
    ]);
    await Promise.all([...keys].map(sKey => this.stopProjectionOnScreen(sKey)));
    new Notice('All projections stopped');
  }

  /** @deprecated compat — stops all projections. */
  async stopProjection(): Promise<void> {
    await this.stopAllProjections();
  }

  /** Whether ANY projection is alive. */
  isProjectionAlive(): boolean {
    this.pruneDeadProjections();
    return this.activeProjections.size > 0;
  }

  /** Whether a specific screen has a live projection. */
  isProjectionAliveOnScreen(sKey: string): boolean {
    this.pruneDeadProjections();
    return this.activeProjections.has(sKey);
  }

  /** Get the set of screenKeys currently occupied by projections. */
  getOccupiedScreenKeys(): Set<string> {
    this.pruneDeadProjections();
    return new Set(this.activeProjections.keys());
  }

  /** Get all live projections as an array. */
  getLiveProjections(): ProjectionState[] {
    this.pruneDeadProjections();
    return Array.from(this.activeProjections.values());
  }

  /** Find the projection showing a specific mapId, if any. */
  getProjectionForMap(mapId: string): { screenKey: string; state: ProjectionState } | null {
    this.pruneDeadProjections();
    for (const [sKey, proj] of this.activeProjections) {
      if (proj.mapId === mapId) return { screenKey: sKey, state: proj };
    }
    return null;
  }

  /** Get all available screens. */
  async getScreens(sourceWindow?: Window): Promise<ScreenInfo[]> {
    return enumerateScreens(sourceWindow);
  }

  // ── Housekeeping ────────────────────────────────────────────────

  /**
   * Remove projections whose leaves are no longer connected.
   * Also checks that the host window is still alive (covers Electron
   * popout crashes and force-closed windows).
   */
  private isLeafAlive(leaf: WorkspaceLeaf): boolean {
    try {
      const container = leaf.view?.containerEl;
      if (!container?.isConnected) return false;
      const win = container.ownerDocument?.defaultView;
      return !win || win === window || !win.closed;
    } catch {
      return false;
    }
  }

  /** Forget an overlay without detaching a leaf reused by primary content. */
  private clearHandoutTracking(sKey: string): void {
    this.handoutLeaves.delete(sKey);
    this.handoutReturnStates.delete(sKey);
    const spm = this.plugin.sessionProjectionManager;
    if (spm?.isActive() && spm.isManagedScreen(sKey) && spm.hasActiveHandout(sKey)) {
      spm.clearHandout(sKey);
    }
  }

  private pruneDeadProjections(): void {
    const spm = this.plugin.sessionProjectionManager;
    const isReplacedManagedLeaf = (sKey: string, leaf: WorkspaceLeaf) =>
      spm?.isActive() && spm.isManagedScreen(sKey) && spm.getManagedLeaf(sKey) !== leaf;
    for (const [sKey, proj] of this.activeProjections) {
      if (!this.isLeafAlive(proj.leaf) || isReplacedManagedLeaf(sKey, proj.leaf)) {
        this.rememberMapCamera(sKey);
        this.activeProjections.delete(sKey);
        if (this.handoutLeaves.get(sKey) === proj.leaf) this.clearHandoutTracking(sKey);
      }
    }
    for (const [sKey, leaf] of this.handoutLeaves) {
      if (!this.isLeafAlive(leaf) || isReplacedManagedLeaf(sKey, leaf)) this.clearHandoutTracking(sKey);
    }
    for (const [sKey, saved] of this.handoutReturnStates) {
      if (!this.isLeafAlive(saved.leaf) || isReplacedManagedLeaf(sKey, saved.leaf)) {
        this.handoutReturnStates.delete(sKey);
      }
    }
  }

  // ── Per-monitor calibration persistence ─────────────────────────

  /** Retrieve the stored calibration for a given screen, or null. */
  getCalibrationForScreen(screen: ScreenInfo): ProjectionTarget | null {
    const key = screenKey(screen);
    return this.plugin.settings.projectionTargets.find(t => t.screenKey === key) ?? null;
  }

  /** Save or update calibration for a screen. */
  async saveCalibrationForScreen(screen: ScreenInfo, calibration: TabletopCalibration): Promise<void> {
    const key = screenKey(screen);
    const targets = this.plugin.settings.projectionTargets;
    const existing = targets.findIndex(t => t.screenKey === key);

    const entry: ProjectionTarget = {
      screenKey: key,
      screenLabel: screen.label,
      screenBounds: { left: screen.left, top: screen.top, width: screen.width, height: screen.height },
      devicePixelRatio: screen.devicePixelRatio,
      calibration,
    };

    if (existing >= 0) {
      targets[existing] = entry;
    } else {
      targets.push(entry);
    }

    await this.plugin.saveSettings();
  }

  /** Remove stored calibration for a screen. */
  async removeCalibrationForScreen(screen: ScreenInfo): Promise<void> {
    const key = screenKey(screen);
    this.plugin.settings.projectionTargets = this.plugin.settings.projectionTargets.filter(t => t.screenKey !== key);
    await this.plugin.saveSettings();
  }

  // ── Auto-calibration ─────────────────────────────────────────────

  /**
   * Ensure calibration data exists for a screen.
   * If no manual calibration is saved, auto-detect physical dimensions
   * from EDID via WMI and compute pixelsPerMm automatically.
   */
  private async ensureCalibration(screen: ScreenInfo): Promise<void> {
    const existingPerScreen = this.getCalibrationForScreen(screen);

    // Only skip if this specific screen already has calibration data
    if (existingPerScreen) return;

    const autoCal = this.autoCalibrate(screen);
    if (autoCal) {
      await this.saveCalibrationForScreen(screen, autoCal);
      new Notice(
        `Auto-calibrated ${screen.label}: ` +
        `${autoCal.monitorDiagonalInch}" diagonal, ` +
        `${autoCal.pixelsPerMm.toFixed(1)} px/mm`
      );
    }
  }

  /**
   * Attempt to compute calibration from the monitor's EDID physical
   * dimensions (queried via WMI on Windows).
   *
   * @returns A TabletopCalibration if physical dimensions were found,
   *          or null if detection failed.
   */
  private autoCalibrate(screen: ScreenInfo): TabletopCalibration | null {
    try {
      const monitors = queryPhysicalMonitorSizes();
      if (!monitors.length) return null;

      const matched = matchScreenToPhysical(screen.label, monitors);
      if (!matched || matched.widthCm <= 0) return null;

      const physWidthMm = matched.widthCm * 10;
      const physHeightMm = matched.heightCm * 10;
      const pixelsPerMm = screen.width / physWidthMm;
      const diagMm = Math.sqrt(physWidthMm ** 2 + physHeightMm ** 2);
      const diagInch = Math.round((diagMm / 25.4) * 10) / 10;

      return {
        monitorDiagonalInch: diagInch,
        pixelsPerMm,
        miniBaseMm: 25, // standard D&D miniature base
      };
    } catch (e) {
      console.warn('ProjectionManager: autoCalibrate failed', e);
      return null;
    }
  }

  // ── Internals ───────────────────────────────────────────────────

  /**
   * Position the popout window on the target screen and request fullscreen.
   *
   * Strategy 1 (preferred): Use Electron's BrowserWindow.setBounds() +
   * setFullScreen() — this is the only reliable way to move an Electron
   * window to a specific monitor.
   *
   * Strategy 2: requestFullscreen({ screen }) from the Multi-Screen
   * Window Placement API (Chromium spec, may not work in Electron).
   *
   * Strategy 3: moveTo/resizeTo with retries + manual fullscreen.
   */
  async positionAndFullscreen(leaf: WorkspaceLeaf, screen: ScreenInfo): Promise<void> {
    try {
      const win: Window | null = (leaf as any).containerEl?.win
        ?? leaf.view?.containerEl?.ownerDocument?.defaultView
        ?? null;

      if (!win || win === window) return;

      const pv = leaf.view as PlayerMapView | undefined;
      const targetBounds = {
        x: Math.round(screen.left),
        y: Math.round(screen.top),
        width: Math.round(screen.width),
        height: Math.round(screen.height),
      };

      // ── Strategy 1: Electron BrowserWindow API ──────────────────
      const bw = this.getElectronBrowserWindow(win);
      if (bw) {
        bw.setBounds(targetBounds);
        await new Promise(r => setTimeout(r, 200));
        bw.setFullScreen(true);

        if (pv && typeof (pv as any).hideObsidianChrome === 'function') {
          (pv as any).isFullscreen = true;
          (pv as any).hideObsidianChrome();
        } else {
          this.hidePopoutChrome(win);
        }
        return;
      }

      // ── Strategy 2: requestFullscreen({ screen }) ───────────────
      if (screen._native) {
        try {
          await win.document.documentElement.requestFullscreen({
            screen: screen._native,
          } as any);
          if (pv && typeof (pv as any).hideObsidianChrome === 'function') {
            (pv as any).isFullscreen = true;
            (pv as any).hideObsidianChrome();
          } else {
            this.hidePopoutChrome(win);
          }
          return;
        } catch (e) {
          console.warn('ProjectionManager: requestFullscreen({ screen }) failed', e);
        }
      }

      // ── Strategy 3: moveTo / resizeTo with retries ──────────────
      const place = () => {
        win.moveTo(targetBounds.x, targetBounds.y);
        win.resizeTo(targetBounds.width, targetBounds.height);
      };
      place();
      setTimeout(place, 150);
      setTimeout(place, 400);
      setTimeout(place, 800);

      setTimeout(() => {
        try {
          if (pv && typeof pv.toggleFullscreen === 'function') {
            if (!(pv as any).isFullscreen) {
              pv.toggleFullscreen();
            }
          } else {
            this.hidePopoutChrome(win);
            win.document.documentElement.requestFullscreen().catch(() => {});
          }
        } catch { /* fullscreen may be blocked by policy */ }
      }, 1000);
    } catch (e) {
      console.warn('ProjectionManager: positionAndFullscreen failed', e);
    }
  }

  /** Hide Obsidian chrome (tabs, title bar, status bar) in a popout window. */
  hidePopoutChrome(win: Window): void {
    const doc = win.document;
    const existingStyle = doc.getElementById('dnd-projection-chrome-hide');
    if (existingStyle) return;

    const style = doc.createElement('style');
    style.id = 'dnd-projection-chrome-hide';
    style.textContent = `
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        background: #000 !important;
        overflow: hidden !important;
      }
      .app-container {
        padding: 0 !important;
        background: #000 !important;
      }
      .workspace {
        padding: 0 !important;
        background: #000 !important;
      }
      .workspace-split {
        margin: 0 !important;
        padding: 0 !important;
        background: #000 !important;
      }
      .workspace-tab-header-container { display: none !important; }
      .view-header { display: none !important; }
      .titlebar { display: none !important; }
      .sidebar-toggle-button { display: none !important; }
      .status-bar { display: none !important; }
      .mod-root {
        top: 0 !important;
        padding: 0 !important;
        margin: 0 !important;
        background: #000 !important;
      }
      .workspace-leaf {
        padding: 0 !important;
        margin: 0 !important;
      }
      .workspace-leaf-content {
        position: relative !important;
        padding: 0 !important;
        margin: 0 !important;
      }
      .workspace-leaf-content::before { display: none !important; }
      .view-content {
        padding: 0 !important;
        margin: 0 !important;
        height: 100% !important;
      }
    `;
    doc.head.appendChild(style);
  }

  /**
   * Attempt to obtain the Electron `BrowserWindow` handle for a popout
   * window.  Uses dynamic require to avoid esbuild bundling issues.
   */
  getElectronBrowserWindow(popoutWin: Window): any {
    // Dynamic require so esbuild doesn't try to resolve Electron modules.
    const _require: NodeRequire | undefined =
      (popoutWin as any).require ?? (globalThis as any).require;

    if (!_require) return null;

    // Method 1: @electron/remote from the popout window's renderer context.
    try {
      const remote = _require('@electron/remote');
      if (remote?.getCurrentWindow) {
        const bw = remote.getCurrentWindow();
        if (bw && typeof bw.setBounds === 'function') {
          return bw;
        }
      }
    } catch { /* module not available */ }

    // Method 2: Look up via the main window's @electron/remote.
    try {
      const mainReq: NodeRequire | undefined = (window as any).require;
      if (mainReq) {
        const remote = mainReq('@electron/remote');
        if (remote?.BrowserWindow && remote?.getCurrentWindow) {
          const mainBW = remote.getCurrentWindow();
          const all: any[] = remote.BrowserWindow.getAllWindows();
          // Filter to non-main, non-destroyed windows; pick most recent.
          const others = all
            .filter((w: any) => w.id !== mainBW?.id && !w.isDestroyed())
            .sort((a: any, b: any) => b.id - a.id);
          if (others.length > 0) return others[0];
        }
      }
    } catch { /* module not available */ }

    // Method 3: Legacy electron.remote (pre-Electron 14).
    try {
      const electron = _require('electron');
      if (electron?.remote?.getCurrentWindow) {
        const bw = electron.remote.getCurrentWindow();
        if (bw && typeof bw.setBounds === 'function') return bw;
      }
    } catch { /* not available */ }

    return null;
  }

  /**
   * Apply the stored calibration for a screen to a player view.
   * If no calibration exists, falls back to the global tabletop calibration.
   * @returns true if a calibration scale was actually applied.
   */
  private getCalibrationScale(screen: ScreenInfo, mapConfig: any): number | null {
    const target = this.getCalibrationForScreen(screen);
    const cal: TabletopCalibration | null = target?.calibration ?? this.plugin.settings.tabletopCalibration;
    const gridSize = ((mapConfig?.gridSizeW || mapConfig?.gridSize || 0) + (mapConfig?.gridSizeH || mapConfig?.gridSize || 0)) / 2;
    if (!cal || gridSize <= 0) return null;

    // Scale such that (gridSize * scale) CSS px == (miniBaseMm * pixelsPerMm)
    const calibratedScale = (cal.pixelsPerMm * cal.miniBaseMm) / gridSize;
    return Math.max(0.001, Math.min(100, calibratedScale));
  }

  private applyCalibration(pv: PlayerMapView, screen: ScreenInfo, mapConfig: any): boolean {
    const scale = this.getCalibrationScale(screen, mapConfig);
    if (typeof pv.setProjectionCameraMode === 'function') {
      pv.setProjectionCameraMode('battle', scale);
    } else if (scale !== null) {
      pv.setTabletopScale?.(scale);
    }
    return scale !== null;
  }

  private fitNewFreeCamera(pv: PlayerMapView, projection: ProjectionState) {
    if (typeof pv.fitProjectionCamera !== 'function') return;
    const version = pv.getCameraCommandVersion();
    const key = screenKey(projection.screen);
    pv.onMapReady(() => {
      if (!this.destroyed && this.activeProjections.get(key) === projection && projection.mode === 'free'
          && projection.leaf.view === pv && pv.getMapId() === projection.mapId
          && pv.getCameraCommandVersion() === version && !this.handoutLeaves.has(key)) pv.fitProjectionCamera();
    });
  }

  /**
   * Auto-rotate the map 90° if that orientation fills the screen better,
   * and (when no physical calibration is active) scale the map to fit.
   * Always centers the map in the viewport afterwards.
   *
   * Waits for the player view image to load before making the decision.
   */
  private autoOrientAndFit(pv: PlayerMapView, screen: ScreenInfo, applyFitScale: boolean,
    onComplete?: () => void, stillCurrent = () => true): void {
    let completed = false;
    const finish = () => { if (!completed) { completed = true; onComplete?.(); } };
    const version = pv.getCameraCommandVersion?.();

    const tryOrient = (): boolean => {
      if (!stillCurrent() || pv.getCameraCommandVersion?.() !== version) {
        finish();
        return true;
      }
      const img: HTMLImageElement | null = (pv as any).mapImage;
      if (!img || !(img as any).complete || !img.naturalWidth || !img.naturalHeight) return false;

      const mw = img.naturalWidth;
      const mh = img.naturalHeight;
      const sw = screen.width;
      const sh = screen.height;

      // Fit scale for the two possible orientations
      const scaleNormal  = Math.min(sw / mw, sh / mh);
      const scaleRotated = Math.min(sw / mh, sh / mw);

      // Auto-rotate when 90° rotation yields ≥ 20 % more coverage
      const shouldRotate = scaleRotated > scaleNormal * 1.2;
      if (shouldRotate) {
        pv.setTabletopRotation(90);
      }

      // When no per-monitor calibration is active, scale the map to fill
      // the screen as closely as possible.
      if (applyFitScale) {
        const fitScale = shouldRotate ? scaleRotated : scaleNormal;
        pv.setTabletopScale(fitScale);
        if (typeof (pv as any).syncCanvasToImage === 'function') {
          (pv as any).syncCanvasToImage();
        }
      }

      // Center the map in the viewport (poll until layout is ready)
      this.centerMapInViewport(pv, finish);

      return true;
    };

    // Try immediately; if the image hasn't loaded yet, poll up to ~7.5 s.
    if (!tryOrient()) {
      let attempts = 0;
      const interval = setInterval(() => {
        attempts++;
        if (tryOrient()) {
          clearInterval(interval);
        } else if (attempts > 30) {
          clearInterval(interval);
          finish();  // don't hang forever
        }
      }, 250);
    }
  }

  /**
   * Center the map image in the player view viewport.
   *
   * The viewport may not have real layout dimensions immediately after
   * the popout window opens, so this method polls up to ~3 s until the
   * container reports a non-zero size, then computes the correct pan.
   */
  private centerMapInViewport(pv: PlayerMapView, onComplete?: () => void): void {
    let completed = false;
    const finish = () => { if (!completed) { completed = true; onComplete?.(); } };
    const initialCameraVersion = typeof (pv as any).getCameraCommandVersion === 'function'
      ? (pv as any).getCameraCommandVersion()
      : null;

    const tryCenter = (): boolean => {
      if (initialCameraVersion !== null
          && typeof (pv as any).getCameraCommandVersion === 'function'
          && (pv as any).getCameraCommandVersion() !== initialCameraVersion) {
        finish();
        return true;
      }

      const img: HTMLImageElement | null = (pv as any).mapImage;
      const container: HTMLElement | null = (pv as any).mapContainer;
      if (!img || !container) return false;

      const rect = container.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;

      const s = (pv as any).tabletopScale || 1;
      const deg = ((pv as any).tabletopRotation || 0);
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      const mw = img.naturalWidth * s;
      const mh = img.naturalHeight * s;

      // Compute rotated bounding box
      const corners = [
        { x: 0, y: 0 }, { x: mw, y: 0 },
        { x: 0, y: mh }, { x: mw, y: mh },
      ].map(p => ({
        x: cos * p.x - sin * p.y,
        y: sin * p.x + cos * p.y,
      }));
      const minX = Math.min(...corners.map(p => p.x));
      const maxX = Math.max(...corners.map(p => p.x));
      const minY = Math.min(...corners.map(p => p.y));
      const maxY = Math.max(...corners.map(p => p.y));

      const bboxW = maxX - minX;
      const bboxH = maxY - minY;

      // Center: pan so that the bbox center aligns with viewport center
      const panX = (rect.width - bboxW) / 2 - minX;
      const panY = (rect.height - bboxH) / 2 - minY;

      (pv as any).tabletopPanX = panX;
      (pv as any).tabletopPanY = panY;

      // Re-apply transform with the new pan
      if (typeof (pv as any).applyTabletopTransform === 'function') {
        (pv as any).applyTabletopTransform();
      }

      finish();
      return true;
    };

    // Try immediately, then poll with increasing delays
    if (!tryCenter()) {
      const delays = [100, 200, 400, 600, 1000, 1500, 2000, 3000];
      let i = 0;
      const retry = () => {
        if (tryCenter()) return;  // finish() called inside tryCenter → applyTabletopTransform path
        if (i >= delays.length) { finish(); return; }  // give up → still fade in
        setTimeout(retry, delays[i++]);
      };
      setTimeout(retry, delays[i++]);
    }
  }
}
