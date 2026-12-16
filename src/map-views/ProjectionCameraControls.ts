import { getLanguage, Notice } from "obsidian";
import type { MapCameraTarget, ProjectionManager } from "../projection/ProjectionManager";
import { pointInProjectionFrame, type CameraPoint } from "./projectionCameraGeometry";

export class ProjectionCameraControls {
  private target?: MapCameraTarget;
  private stopCameraListener?: () => void;
  private stopProjectionListener: () => void;
  private frameRequest = 0;
  private drag?: { view: MapCameraTarget["view"]; offset: CameraPoint };
  private panel: HTMLElement;
  private frameLayer: HTMLElement;
  private frame: HTMLElement;
  private targetSelect: HTMLSelectElement;
  private modeSelect: HTMLSelectElement;
  private manualButton: HTMLButtonElement;
  private followButton: HTMLButtonElement;
  private moveButton: HTMLButtonElement;
  private zoomButtons: HTMLButtonElement[] = [];
  private scaleLabel: HTMLElement;
  private ownerWindow: Window;
  private german = getLanguage().startsWith("de");

  private label(english: string, german: string) { return this.german ? german : english; }

  constructor(
    private manager: ProjectionManager,
    private mapId: string,
    dropdown: HTMLElement,
    wrapper: HTMLElement,
    private playerMenu: HTMLButtonElement,
    private toMapPoint: (x: number, y: number) => CameraPoint,
    private imageScale: () => CameraPoint,
    private enableFrameTool: () => void,
    private follow: (view: MapCameraTarget["view"]) => void,
  ) {
    this.ownerWindow = wrapper.ownerDocument.defaultView ?? window;
    this.panel = dropdown.createDiv({ cls: "dnd-map-camera-controls" });
    dropdown.prepend(this.panel);
    this.panel.createDiv({ cls: "dnd-map-pv-dropdown-label", text: this.label("Player camera", "Spielerkamera") });
    this.targetSelect = this.panel.createEl("select", { attr: { "aria-label": this.label("Player display", "Spieleranzeige") } });
    this.targetSelect.addEventListener("change", () => this.refreshTargets(this.targetSelect.value));
    const modes = this.panel.createDiv({ cls: "dnd-map-camera-row" });
    this.manualButton = modes.createEl("button", { text: this.label("Manual", "Manuell") });
    this.followButton = modes.createEl("button", { text: this.label("Follow", "Folgen") });
    this.manualButton.onclick = () => this.getSelectedTarget()?.view.setCameraFollowing(false);
    this.followButton.onclick = () => {
      const view = this.getSelectedTarget()?.view;
      if (!view) return;
      view.setCameraFollowing(true);
      this.follow(view);
    };
    this.modeSelect = this.panel.createEl("select", { attr: { "aria-label": this.label("Projection mode", "Projektionsmodus") } });
    this.modeSelect.createEl("option", { value: "free", text: "Free Mode" });
    this.modeSelect.createEl("option", { value: "battle", text: "Battle Mode" });
    this.modeSelect.addEventListener("change", async () => {
      const target = this.getSelectedTarget();
      if (!target?.screenKey) return;
      this.modeSelect.disabled = true;
      try {
        await this.manager.setMapProjectionMode(target.screenKey, this.mapId, this.modeSelect.value === "battle" ? "battle" : "free");
      } catch (error) {
        new Notice(error instanceof Error ? error.message : String(error));
      } finally {
        this.refreshTargets();
      }
    });
    const zoom = this.panel.createDiv({ cls: "dnd-map-camera-row" });
    for (const [label, factor] of [["Zoom −", 0.8], ["Zoom +", 1.25]] as const) {
      const button = zoom.createEl("button", { text: label });
      button.onclick = () => this.getSelectedTarget()?.view.zoomProjectionCamera(factor);
      this.zoomButtons.push(button);
    }
    const fitButton = this.panel.createEl("button", { text: this.label("Whole map", "Ganze Karte") });
    fitButton.onclick = () => this.getSelectedTarget()?.view.fitProjectionCamera();
    this.zoomButtons.push(fitButton);
    this.scaleLabel = this.panel.createDiv({ cls: "dnd-map-camera-scale", attr: { "aria-live": "polite" } });
    const frameActions = this.panel.createDiv({ cls: "dnd-map-camera-row" });
    this.moveButton = frameActions.createEl("button", { text: this.label("Move frame", "Rahmen verschieben") });
    this.moveButton.onclick = () => this.enableFrameTool();
    for (const [label, angle, description] of [["↶", -90, "Rotate player view left"], ["↷", 90, "Rotate player view right"]] as const) {
      const button = frameActions.createEl("button", { text: label, attr: { "aria-label": description, title: description } });
      button.onclick = () => this.rotate(angle);
    }
    this.frameLayer = wrapper.createDiv({ cls: "dnd-map-camera-frame-layer", attr: { "aria-hidden": "true" } });
    this.frame = this.frameLayer.createDiv({ cls: "dnd-map-camera-frame" });
    for (const edge of ["top", "right", "bottom", "left"]) {
      const handle = this.frame.createDiv({ cls: `dnd-map-camera-edge is-${edge}` });
      handle.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !this.startDrag(this.toMapPoint(event.clientX, event.clientY), true)) return;
        event.preventDefault();
        event.stopPropagation();
        handle.setPointerCapture(event.pointerId);
      });
      handle.addEventListener("pointermove", event => {
        if (handle.hasPointerCapture(event.pointerId)) this.moveDrag(this.toMapPoint(event.clientX, event.clientY));
      });
      handle.addEventListener("lostpointercapture", () => this.endDrag());
    }
    this.stopProjectionListener = manager.onChange(() => this.refreshTargets());
    this.refreshTargets();
  }

  refreshTargets(selected = this.target?.key) {
    const targets = this.manager.getMapCameraTargets(this.mapId);
    const next = targets.find(item => item.key === selected) ?? targets[0];
    if (this.target?.view !== next?.view) {
      this.endDrag();
      this.stopCameraListener?.();
      this.stopCameraListener = next?.view.onCameraChange(() => this.scheduleFrame());
    }
    this.target = next;
    this.targetSelect.empty();
    for (const target of targets) this.targetSelect.createEl("option", { value: target.key, text: target.label });
    this.targetSelect.value = next?.key ?? "";
    this.targetSelect.disabled = targets.length < 2;
    this.panel.hidden = !next;
    this.drawFrame();
  }

  getSelectedTarget(): MapCameraTarget | undefined {
    if (!this.target) return;
    return this.manager.getMapCameraTargets(this.mapId)
      .find(target => target.key === this.target?.key && target.view === this.target.view);
  }

  scheduleFrame() {
    if (this.frameRequest) return;
    this.frameRequest = this.ownerWindow.requestAnimationFrame(() => {
      this.frameRequest = 0;
      this.drawFrame();
    });
  }

  private drawFrame() {
    if (this.target && !this.getSelectedTarget()) {
      this.refreshTargets();
      return;
    }
    const target = this.target;
    const view = target?.view;
    const frame = view?.getProjectionCameraFrame();
    const follow = view?.isCameraFollowing() === true;
    this.frame.hidden = !frame;
    const tracking = follow ? this.followButton.textContent : this.manualButton.textContent;
    this.playerMenu.setText(target ? `👁️ ${tracking} ▼` : "👁️ Player View ▼");
    this.playerMenu.setAttribute("aria-label", target ? `Player View · ${tracking}` : "Player View");
    if (!target) return;
    const mode = view!.getProjectionCameraMode();
    this.modeSelect.value = mode;
    this.modeSelect.disabled = !target.screenKey;
    this.manualButton.setAttribute("aria-pressed", String(!follow));
    this.followButton.setAttribute("aria-pressed", String(follow));
    this.manualButton.toggleClass("mod-cta", !follow);
    this.followButton.toggleClass("mod-cta", follow);
    this.moveButton.disabled = !frame;
    for (const button of this.zoomButtons) button.disabled = !frame || mode === "battle";
    const calibrated = view!.isProjectionCameraCalibrated();
    this.scaleLabel.setText(mode === "free" ? "" : calibrated
      ? this.label("Calibrated scale locked", "Kalibrierter Massstab fix")
      : this.label("Battle scale locked · no calibration", "Massstab fix · keine Kalibrierung"));
    const imageScale = this.imageScale();
    this.frameLayer.style.transform = `scale(${imageScale.x}, ${imageScale.y})`;
    if (frame) Object.assign(this.frame.style, {
      width: `${frame.width}px`, height: `${frame.height}px`,
      left: `${frame.center.x - frame.width / 2}px`, top: `${frame.center.y - frame.height / 2}px`,
      transform: `rotate(${frame.rotation}deg)`,
    });
    if (view!.isCameraAnimating()) this.scheduleFrame();
  }

  startDrag(point: CameraPoint, onEdge = false): boolean {
    const view = this.getSelectedTarget()?.view;
    const frame = view?.getProjectionCameraFrame();
    if (!view || !frame || (!onEdge && !pointInProjectionFrame(point, frame))) return false;
    this.drag = { view, offset: { x: point.x - frame.center.x, y: point.y - frame.center.y } };
    return true;
  }

  moveDrag(point: CameraPoint): boolean {
    const drag = this.drag;
    if (!drag || drag.view !== this.getSelectedTarget()?.view) return false;
    drag.view.moveProjectionCamera(point.x - drag.offset.x, point.y - drag.offset.y);
    return true;
  }

  endDrag() { this.drag = undefined; }
  rotate(degrees: number) { this.getSelectedTarget()?.view.rotateProjectionCamera(degrees); }

  destroy() {
    this.stopCameraListener?.();
    this.stopProjectionListener();
    if (this.frameRequest) this.ownerWindow.cancelAnimationFrame(this.frameRequest);
    this.frameLayer.remove();
    this.panel.remove();
  }
}
