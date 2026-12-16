import { getLanguage, Modal, Notice, Setting, type App } from "obsidian";
import {
  MAX_DIM_LIGHT_VERTICES, pointInDimLightPolygon, traceDimLightPolygon, validateDimLightZone,
  type DimLightBounds, type DimLightZone, type DimLightZoneChange,
} from "../map/dimLightZones";
import { pointSegmentDistanceSquared, type MapPoint } from "../map/tokenDragRoute";

const localized = (english: string, german: string) => getLanguage().startsWith("de") ? german : english;
export const dimLightToolName = () => localized("Dim-light zone", "Dämmerlicht-Zone");
export const dimLightDrawingHint = () => localized(
  "Click the vertices. Click the first point or press Enter to close the polygon.",
  "Klicke die Eckpunkte an. Klicke zum Schliessen erneut auf den ersten Punkt oder drücke Enter.",
);

class EditDimLightZoneModal extends Modal {
  constructor(app: App, private zone: DimLightZone, private create: boolean,
    private save: (change: DimLightZoneChange) => Promise<boolean>) { super(app); }

  onOpen() {
    this.titleEl.setText(dimLightToolName());
    let name = this.zone.name;
    let active = this.zone.active;
    new Setting(this.contentEl).setName(localized("Name", "Name"))
      .addText(input => input.setValue(name).onChange(value => { name = value; }));
    new Setting(this.contentEl).setName(localized("Active", "Aktiv"))
      .addToggle(input => input.setValue(active).onChange(value => { active = value; }));
    const actions = new Setting(this.contentEl);
    if (!this.create) {
      actions.addButton(button => button.setButtonText(localized("Delete zone", "Zone löschen"))
        .setWarning().onClick(async () => {
          if (await this.save({ type: "remove", id: this.zone.id })) this.close();
        }));
    }
    actions.addButton(button => button.setButtonText(localized("Save", "Speichern")).setCta().onClick(async () => {
      button.setDisabled(true);
      const change: DimLightZoneChange = this.create
        ? { type: "create", zone: { ...this.zone, name, active } }
        : { type: "edit", id: this.zone.id, changes: { name, active } };
      if (await this.save(change)) this.close();
      else button.setDisabled(false);
    }));
  }

  onClose() { this.contentEl.empty(); }
}

/** Draws GM-only handles and keeps uncommitted vertices off the live map. */
export class DimLightZoneEditor {
  private draft: MapPoint[] = [];
  private hover?: MapPoint;
  private drag?: { original: DimLightZone; zone: DimLightZone; index: number };

  constructor(
    private app: App,
    private zones: () => readonly DimLightZone[],
    private bounds: () => DimLightBounds,
    private hitRadius: () => number,
    private redraw: () => void,
    private commit: (change: DimLightZoneChange, original?: DimLightZone) => Promise<boolean>,
  ) {}

  private hit(point: MapPoint, allowInterior: boolean) {
    const tolerance = this.hitRadius() ** 2;
    for (const zone of [...this.zones()].reverse()) {
      const index = zone.points.findIndex(vertex => pointSegmentDistanceSquared(point, vertex, vertex) <= tolerance);
      if (index >= 0) return { zone, index };
      if (zone.points.some((vertex, i) => pointSegmentDistanceSquared(point, vertex,
        zone.points[(i + 1) % zone.points.length]!) <= tolerance)
        || (allowInterior && pointInDimLightPolygon(point, zone.points))) return { zone, index: -1 };
    }
    return null;
  }

  mouseDown(point: MapPoint, drawing: boolean): boolean {
    if (!this.draft.length) {
      const hit = this.hit(point, false);
      if (hit) {
        if (hit.index >= 0) this.drag = { original: hit.zone, zone: structuredClone(hit.zone), index: hit.index };
        else this.edit(hit.zone);
        return true;
      }
    }
    if (!drawing) return false;
    const first = this.draft[0];
    if (first && this.draft.length >= 3 && pointSegmentDistanceSquared(point, first, first) <= this.hitRadius() ** 2) {
      this.finishDraft();
      return true;
    }
    const limit = this.bounds();
    if (point.x < 0 || point.y < 0 || point.x > (limit.width || 100_000) || point.y > (limit.height || 100_000)) return true;
    if (this.draft.length >= MAX_DIM_LIGHT_VERTICES) {
      this.finishDraft();
      return true;
    }
    const last = this.draft[this.draft.length - 1];
    if (!last || Math.hypot(last.x - point.x, last.y - point.y) > 0.1) this.draft.push(point);
    this.hover = point;
    this.redraw();
    return true;
  }

  mouseMove(point: MapPoint) {
    if (this.drag) {
      const bounds = this.bounds();
      const x = Math.max(0, Math.min(bounds.width || 100_000, point.x));
      const y = Math.max(0, Math.min(bounds.height || 100_000, point.y));
      this.drag.zone.points[this.drag.index] = { x, y };
    } else if (this.draft.length) this.hover = point;
    else return false;
    this.redraw();
    return true;
  }

  mouseUp(): boolean {
    const drag = this.drag;
    if (!drag) return false;
    this.drag = undefined;
    this.redraw();
    if (JSON.stringify(drag.original.points) !== JSON.stringify(drag.zone.points)) {
      void this.commit({ type: "edit", id: drag.zone.id, changes: { points: drag.zone.points } }, drag.original);
    }
    return true;
  }

  contextMenu(point: MapPoint, allowInterior: boolean): boolean {
    if (this.draft.length) {
      this.finishDraft();
      return true;
    }
    const hit = this.hit(point, allowInterior);
    if (!hit) return false;
    this.edit(hit.zone);
    return true;
  }

  hasDraft() { return this.draft.length > 0; }
  isDragging() { return this.drag !== undefined; }

  finishDraft() {
    let zone: DimLightZone;
    try {
      zone = validateDimLightZone({
        id: `dim_zone_${crypto.randomUUID()}`, name: dimLightToolName(), active: true, points: this.draft,
      }, this.bounds());
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
      return;
    }
    this.cancel();
    new EditDimLightZoneModal(this.app, zone, true, change => this.commit(change)).open();
  }

  private edit(zone: DimLightZone) {
    new EditDimLightZoneModal(this.app, zone, false, change => this.commit(change, zone)).open();
  }

  cancel(vertexOnly = false): boolean {
    const changed = this.drag !== undefined || (!vertexOnly && this.draft.length > 0);
    this.drag = undefined;
    if (!vertexOnly) {
      this.draft = [];
      this.hover = undefined;
    }
    if (changed) this.redraw();
    return changed;
  }

  draw(ctx: CanvasRenderingContext2D) {
    const radius = this.hitRadius() * 0.5;
    const drawHandles = (points: readonly MapPoint[]) => {
      ctx.setLineDash([]);
      ctx.fillStyle = "#fee2a1";
      ctx.strokeStyle = "#3a270a";
      for (const point of points) {
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, 2 * Math.PI);
        ctx.fill();
        ctx.stroke();
      }
    };
    ctx.save();
    ctx.lineWidth = Math.max(1, radius * 0.5);
    for (const saved of this.zones()) {
      const zone = saved.id === this.drag?.zone.id ? this.drag.zone : saved;
      ctx.setLineDash(zone.active ? [] : [radius, radius]);
      ctx.strokeStyle = zone.active ? "#f7c971" : "#ab9d87";
      traceDimLightPolygon(ctx, zone.points);
      ctx.fillStyle = zone.active ? "rgba(247,201,113,0.16)" : "rgba(171,157,135,0.09)";
      ctx.fill();
      ctx.stroke();
      drawHandles(zone.points);
    }
    if (this.draft.length) {
      ctx.setLineDash([radius, radius]);
      ctx.strokeStyle = "#f7c971";
      traceDimLightPolygon(ctx, this.hover ? [...this.draft, this.hover] : this.draft, false);
      ctx.stroke();
      drawHandles(this.draft);
    }
    ctx.restore();
  }
}
