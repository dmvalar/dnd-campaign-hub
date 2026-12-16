import { MarkdownRenderChild, Modal, Notice, TFile } from "obsidian";
import type DndCampaignHubPlugin from "../main";
import { GM_MAP_VIEW_TYPE } from "../constants";
import type { MarkerDefinition, MarkerReference } from "../marker/MarkerTypes";
import { GmMapView } from "../map-views/GmMapView";
import { quickAddTargetMaps, suggestedQuickAddMarkers } from "./quickAddTokenLinks";
import {
  parseQuickAddTokenWidget, readQuickAddTokenScene, saveQuickAddTokenChange,
  type QuickAddTokenChange, type QuickAddTokenWidget,
} from "./quickAddTokens";

function reportError(error: unknown) {
  new Notice(error instanceof Error ? error.message : String(error));
}

function markerLabel(marker: MarkerDefinition) {
  return marker.campaign ? `${marker.name} (${marker.campaign})` : marker.name;
}

function markerPreview(parent: HTMLElement, plugin: DndCampaignHubPlugin, marker: MarkerDefinition) {
  const preview = parent.createSpan({ cls: "dnd-quick-token-preview", text: marker.icon });
  preview.style.backgroundColor = marker.backgroundColor;
  if (marker.borderColor) preview.style.borderColor = marker.borderColor;
  if (marker.imageFile) {
    const img = preview.createEl("img", {
      attr: { src: plugin.app.vault.adapter.getResourcePath(marker.imageFile), alt: "", loading: "lazy" },
    });
    img.style.objectFit = marker.imageFit ?? "cover";
    img.addEventListener("error", () => img.remove(), { once: true });
  }
}

export async function insertQuickAddTokenWidget(plugin: DndCampaignHubPlugin, file: TFile) {
  const widgetId = `quick_tokens_${crypto.randomUUID()}`;
  try {
    await saveQuickAddTokenChange(plugin.app, file, { type: "create", widgetId }, () => plugin.markerLibrary.getAllMarkers());
    new QuickAddTokenEditor(plugin, file, widgetId).open();
  } catch (error) {
    reportError(error);
  }
}

class QuickAddTokenEditor extends Modal {
  private selected = new Set<string>();
  private query = "";
  private widget?: QuickAddTokenWidget;
  private suggestions = new Set<string>();
  private isOpen = false;
  private saving = false;
  private revision = 0;
  private stopWatching?: () => void;
  private reserve!: HTMLElement;
  private library!: HTMLElement;
  private addButton!: HTMLButtonElement;

  constructor(private plugin: DndCampaignHubPlugin, private file: TFile, private widgetId: string) {
    super(plugin.app);
  }

  onOpen() {
    this.isOpen = true;
    this.titleEl.setText("Edit Quick Add Token");
    this.contentEl.createEl("h3", { text: "Reserve" });
    this.reserve = this.contentEl.createDiv({ cls: "dnd-quick-token-list" });
    this.contentEl.createEl("h3", { text: "Marker library" });
    const search = this.contentEl.createEl("input", {
      type: "search", placeholder: "Search markers…", attr: { "aria-label": "Search markers" },
    });
    search.addEventListener("input", () => {
      this.query = search.value.trim().toLowerCase();
      this.renderLibrary();
    });
    this.library = this.contentEl.createDiv({ cls: "dnd-quick-token-list" });
    const actions = this.contentEl.createDiv({ cls: "dnd-quick-token-actions" });
    this.addButton = actions.createEl("button", { cls: "mod-cta", text: "Add selected" });
    this.addButton.disabled = true;
    this.addButton.addEventListener("click", () => {
      const markerIds = [...this.selected];
      if (markerIds.length) void this.save({ type: "add", widgetId: this.widgetId, markerIds });
    });
    actions.createEl("button", { text: "Done" }).addEventListener("click", () => this.close());
    const { vault } = this.app;
    const watch = vault.on("modify", changed => {
      if (changed === this.file && !this.saving) void this.refresh();
    });
    this.stopWatching = () => vault.offref(watch);
    void this.refresh();
    search.focus();
  }

  onClose() {
    this.isOpen = false;
    this.stopWatching?.();
    this.contentEl.empty();
  }

  private async refresh() {
    const revision = ++this.revision;
    try {
      const content = await this.app.vault.read(this.file);
      if (!this.isOpen || revision !== this.revision) return;
      this.widget = readQuickAddTokenScene(content).widgets.find(widget => widget.widgetId === this.widgetId);
      if (!this.widget) throw new Error("This Quick Add Token widget was removed from the scene.");
      this.suggestions = suggestedQuickAddMarkers(this.plugin, this.file, content);
      this.renderReserve();
      this.renderLibrary();
    } catch (error) {
      if (!this.isOpen || revision !== this.revision) return;
      reportError(error);
      this.close();
    }
  }

  private async save(change: QuickAddTokenChange) {
    if (this.saving) return;
    this.saving = true;
    this.renderReserve();
    this.renderLibrary();
    try {
      await saveQuickAddTokenChange(this.app, this.file, change, () => this.plugin.markerLibrary.getAllMarkers());
      if (change.type === "add") for (const id of change.markerIds) this.selected.delete(id);
    } catch (error) {
      reportError(error);
    } finally {
      this.saving = false;
      if (this.isOpen) await this.refresh();
    }
  }

  private renderReserve() {
    this.reserve.empty();
    const markerIds = this.widget?.markerIds ?? [];
    if (!markerIds.length) this.reserve.createDiv({ text: "No tokens in the reserve." });
    markerIds.forEach((id, index) => {
      const row = this.reserve.createDiv({ cls: "dnd-quick-token-row" });
      const marker = this.plugin.markerLibrary.getMarker(id);
      if (marker) markerPreview(row, this.plugin, marker);
      const name = marker ? markerLabel(marker) : `Missing marker (${id})`;
      row.createSpan({ cls: "dnd-quick-token-name", text: name });
      for (const [offset, text, direction] of [[-1, "↑", "up"], [1, "↓", "down"]] as const) {
        const target = index + offset;
        const button = row.createEl("button", { text, attr: { "aria-label": `Move ${name} ${direction}` } });
        button.disabled = this.saving || target < 0 || target >= markerIds.length;
        button.addEventListener("click", () => {
          const moved = [...markerIds];
          [moved[index], moved[target]] = [moved[target]!, moved[index]!];
          void this.save({ type: "reorder", widgetId: this.widgetId, markerIds: moved });
        });
      }
      const remove = row.createEl("button", { text: "Remove", attr: { "aria-label": `Remove ${name} from reserve` } });
      remove.disabled = this.saving;
      remove.addEventListener("click", () => {
        void this.save({ type: "remove", widgetId: this.widgetId, markerIds: [id] });
      });
    });
  }

  private renderLibrary() {
    this.library.empty();
    const markers = this.plugin.markerLibrary.getAllMarkers();
    const inReserve = new Set(this.widget?.markerIds);
    for (const id of this.selected) if (inReserve.has(id)) this.selected.delete(id);
    const available = markers.filter(marker => !inReserve.has(marker.id)
      && `${markerLabel(marker)} ${marker.id}`.toLowerCase().includes(this.query));
    available.sort((a, b) => Number(this.suggestions.has(b.id)) - Number(this.suggestions.has(a.id))
      || markerLabel(a).localeCompare(markerLabel(b)));
    if (!available.length) this.library.createDiv({ text: "No matching markers." });
    for (const marker of available) {
      const row = this.library.createEl("label", { cls: "dnd-quick-token-row" });
      const checkbox = row.createEl("input", { type: "checkbox" });
      checkbox.checked = this.selected.has(marker.id);
      checkbox.disabled = this.saving;
      markerPreview(row, this.plugin, marker);
      row.createSpan({ cls: "dnd-quick-token-name", text: markerLabel(marker), attr: { title: marker.id } });
      if (this.suggestions.has(marker.id)) row.createSpan({ cls: "dnd-quick-token-detail", text: "Linked to scene" });
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) this.selected.add(marker.id);
        else this.selected.delete(marker.id);
        this.updateAddButton();
      });
    }
    this.updateAddButton();
  }

  private updateAddButton() {
    this.addButton.disabled = this.saving || !this.selected.size;
    this.addButton.setText(this.selected.size ? `Add selected (${this.selected.size})` : "Add selected");
  }
}

export class QuickAddTokenWidgetView extends MarkdownRenderChild {
  private mapId = "";
  private layer: "DM" | "Player" = "DM";
  private renderRevision = 0;
  private countRevision = 0;
  private openingMap = false;

  constructor(
    el: HTMLElement, private plugin: DndCampaignHubPlugin, private file: TFile, private widgetId: string,
  ) {
    super(el);
  }

  onload() {
    const { vault } = this.plugin.app;
    this.registerEvent(vault.on("modify", file => {
      if (file === this.file) void this.render();
    }));
    void this.render();
  }

  onunload() {
    this.renderRevision++;
    this.countRevision++;
    this.stopMapUpdates?.();
  }

  private stopMapUpdates?: () => void;

  private async render() {
    const revision = ++this.renderRevision;
    try {
      const content = await this.plugin.app.vault.read(this.file);
      const widget = readQuickAddTokenScene(content).widgets.find(entry => entry.widgetId === this.widgetId);
      const maps = widget ? await quickAddTargetMaps(this.plugin, this.file, content) : [];
      if (revision !== this.renderRevision) return;
      this.stopMapUpdates?.();
      this.stopMapUpdates = undefined;
      this.containerEl.empty();
      if (!widget) return;
      const root = this.containerEl.createDiv({ cls: "dnd-quick-token-widget" });
      const bar = root.createDiv({ cls: "dnd-quick-token-actions" });
      bar.createEl("strong", { text: "Quick Add Token" });
      bar.createEl("button", { text: "Edit reserve" }).addEventListener("click", () => {
        new QuickAddTokenEditor(this.plugin, this.file, this.widgetId).open();
      });
      if (!maps.some(map => map.id === this.mapId)) this.mapId = maps.length === 1 ? maps[0]!.id : "";
      const settings = root.createDiv({ cls: "dnd-quick-token-actions" });
      const selectMap = settings.createEl("select", { attr: { "aria-label": "Target map" } });
      if (maps.length !== 1) selectMap.createEl("option", { value: "", text: maps.length ? "Choose target map" : "No linked map" });
      for (const map of maps) selectMap.createEl("option", { value: map.id, text: map.name });
      selectMap.value = this.mapId;
      selectMap.disabled = maps.length < 2;
      const selectLayer = settings.createEl("select", { attr: { "aria-label": "Placement layer" } });
      selectLayer.createEl("option", { value: "DM", text: "GM layer" });
      selectLayer.createEl("option", { value: "Player", text: "Player layer" });
      selectLayer.value = this.layer;
      selectLayer.addEventListener("change", () => {
        this.plugin.mapController.cancelQuickTokenPlacement();
        this.layer = selectLayer.value === "Player" ? "Player" : "DM";
      });
      const counts = new Map<string, HTMLElement>();
      const buttons: HTMLButtonElement[] = [];
      const list = root.createDiv({ cls: "dnd-quick-token-list" });
      if (!widget.markerIds.length) list.createDiv({ text: "No tokens in the reserve." });
      for (const id of widget.markerIds) {
        const marker = this.plugin.markerLibrary.getMarker(id);
        const row = list.createDiv({ cls: "dnd-quick-token-row" });
        if (!marker) {
          row.createSpan({ text: `Missing marker (${id})` });
          continue;
        }
        const button = row.createEl("button", { cls: "dnd-quick-token-place", attr: { title: `Place ${marker.name} on the target map` } });
        markerPreview(button, this.plugin, marker);
        button.createSpan({ text: markerLabel(marker) });
        buttons.push(button);
        button.addEventListener("click", () => void this.arm(marker));
        counts.set(id, row.createSpan({ cls: "dnd-quick-token-detail" }));
      }
      const updateTarget = () => {
        for (const button of buttons) button.disabled = !this.mapId;
        void this.updateCounts(counts, this.mapId);
      };
      selectMap.addEventListener("change", () => {
        this.plugin.mapController.cancelQuickTokenPlacement();
        this.mapId = selectMap.value;
        updateTarget();
      });
      this.stopMapUpdates = this.plugin.mapController.onMapChange(mapId => {
        if (mapId === this.mapId) void this.updateCounts(counts, mapId);
      });
      updateTarget();
    } catch (error) {
      if (revision !== this.renderRevision) return;
      this.containerEl.setText(error instanceof Error ? error.message : String(error));
    }
  }

  private async updateCounts(targets: Map<string, HTMLElement>, mapId: string) {
    const revision = ++this.countRevision;
    const config = mapId ? await this.plugin.loadMapAnnotations(mapId) : undefined;
    if (revision !== this.countRevision) return;
    type PlacedMarker = MarkerReference & { tokenGroup?: { members?: MarkerReference[] } };
    const placed: PlacedMarker[] = config?.markers ?? [];
    const instances = placed.flatMap(marker => [marker, ...(marker.tokenGroup?.members ?? [])]);
    for (const [id, target] of targets) {
      const matching = instances.filter(marker => marker.markerId === id);
      const gm = matching.filter(marker => marker.layer === "DM").length;
      const players = matching.filter(marker => (marker.layer ?? "Player") === "Player").length;
      const details = [gm ? `GM: ${gm}` : "", players ? `Player: ${players}` : ""];
      const other = matching.length - gm - players;
      if (other) details.push(`Other layers: ${other}`);
      target.setText(mapId ? matching.length ? details.filter(Boolean).join(" · ") : "0 placed" : "");
    }
  }

  private async arm(marker: MarkerDefinition) {
    if (!this.mapId || this.openingMap) return;
    const { plugin, mapId, layer } = this;
    const { workspace } = plugin.app;
    const request = plugin.mapController.startQuickTokenPlacement();
    this.openingMap = true;
    try {
      const arm = () => plugin.mapController.armQuickTokenPlacement(request, mapId, marker.id, layer);
      if (!arm()) {
        const existing = workspace.getLeavesOfType(GM_MAP_VIEW_TYPE).find(leaf => leaf.view instanceof GmMapView
          && leaf.view.getMapId() === mapId);
        if (existing?.view instanceof GmMapView) {
          await workspace.revealLeaf(existing);
          await existing.view.reloadMapFromDisk();
        } else {
          const leaf = workspace.getLeaf("tab");
          await leaf.setViewState({
            type: GM_MAP_VIEW_TYPE, active: true,
            state: { mapId, notePath: this.file.path, sourceConfig: JSON.stringify({ mapId }) },
          });
        }
        if (!plugin.mapController.isQuickPlacementRequestCurrent(request)) return;
        if (!arm()) throw new Error("The target map is unavailable or changed while opening. Select the token again.");
      }
      new Notice(`Click the map to place ${marker.name} on the ${layer === "DM" ? "GM" : "Player"} layer. Escape cancels.`);
    } catch (error) {
      reportError(error);
    } finally {
      this.openingMap = false;
    }
  }
}

export function renderQuickAddTokenWidget(
  source: string, el: HTMLElement, ctx: import("obsidian").MarkdownPostProcessorContext, plugin: DndCampaignHubPlugin,
) {
  const file = plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
  if (!(file instanceof TFile)) return;
  try {
    const widget = parseQuickAddTokenWidget(source);
    ctx.addChild(new QuickAddTokenWidgetView(el, plugin, file, widget.widgetId));
  } catch (error) {
    el.setText(error instanceof Error ? error.message : String(error));
  }
}
