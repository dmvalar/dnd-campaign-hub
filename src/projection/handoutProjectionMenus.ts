import { App, Menu, Modal, Notice } from "obsidian";
import type DndCampaignHubPlugin from "../main";
import { screenKey, type ScreenInfo } from "../utils/ScreenEnumeration";
import type { HandoutContentType } from "./types";

/** Enumerate when opened, then project from a fresh user click on a monitor. */
export class HandoutMonitorPicker extends Modal {
  private request = 0;

  constructor(app: App, private plugin: DndCampaignHubPlugin, private select: (screen: ScreenInfo) => Promise<void>, private sourceWindow?: Window) {
    super(app);
  }

  async onOpen(): Promise<void> {
    const request = ++this.request;
    this.contentEl.empty();
    this.contentEl.createEl("h3", { text: "Project to monitor" });
    const loading = this.contentEl.createEl("p", { text: "Finding monitors…" });
    try {
      const screens = await this.plugin.projectionManager.getScreens(this.sourceWindow ?? this.contentEl.ownerDocument?.defaultView ?? undefined);
      if (request !== this.request) return;
      loading.remove();
      const unique = new Map(screens.map(screen => [screenKey(screen), screen]));
      if (!unique.size) this.contentEl.createEl("p", { text: "No monitors are available." });
      for (const screen of unique.values()) {
        const button = this.contentEl.createEl("button", {
          text: `${screen.label} — ${screen.width} × ${screen.height}${screen.isPrimary ? " (primary)" : ""}`,
          cls: "dnd-handout-monitor-choice",
          attr: { type: "button" },
        });
        button.addEventListener("click", () => {
          this.close();
          void this.select(screen).catch(error => {
            console.error("[HandoutProjection] Could not project handout", error);
            new Notice("Could not project the handout. Check the projection window and try again.");
          });
        });
        const key = screenKey(screen);
        if (this.plugin.projectionManager.hasActiveHandout(key)) {
          const stop = this.contentEl.createEl("button", {
            text: `Stop handout on ${screen.label}`,
            cls: "dnd-handout-monitor-choice",
            attr: { type: "button" },
          });
          stop.addEventListener("click", () => {
            this.close();
            void this.plugin.projectionManager.stopHandout(key).catch(error => {
              console.error("[HandoutProjection] Could not stop handout", error);
              new Notice("Could not stop the handout. Try closing its projection window.");
            });
          });
        }
      }
    } catch (error) {
      if (request !== this.request) return;
      loading.setText("Could not list monitors. Close this dialog and try again.");
      console.error("[HandoutProjection] Could not list monitors", error);
    }
  }

  onClose(): void {
    this.request++;
    this.contentEl.empty();
  }
}

/** Existing monitor shortcuts plus a picker for every connected display. */
export function addHandoutProjectionItems(
  plugin: DndCampaignHubPlugin,
  menu: Menu,
  filePath: string,
  contentType: HandoutContentType,
  imageSource?: string,
  label?: string,
  sourceWindow?: Window,
): void {
  const manager = plugin.projectionManager;
  const select = (screen: ScreenInfo) => imageSource
    ? manager.projectImageSource(imageSource, label || "Image", screen)
    : manager.projectHandout(filePath, contentType, screen);
  menu.addItem(item => item.setTitle("Project to monitor…").setIcon("monitor")
    .onClick(() => new HandoutMonitorPicker(plugin.app, plugin, select, sourceWindow).open()));

  const targets = new Map<string, { screen: ScreenInfo; label: string }>();
  const session = plugin.sessionProjectionManager;
  for (const state of session?.isActive() ? session.getAllScreenStates() : []) {
    targets.set(screenKey(state.screen), { screen: state.screen, label: state.config.screenLabel });
  }
  for (const projection of manager.getLiveProjections()) {
    const key = screenKey(projection.screen);
    if (!targets.has(key)) targets.set(key, { screen: projection.screen, label: projection.screen.label });
  }
  for (const target of targets.values()) {
    menu.addItem(item => item.setTitle(`Project to ${target.label}`).setIcon("monitor")
      .onClick(async () => {
        try { await select(target.screen); }
        catch (error) {
          console.error("[HandoutProjection] Could not project handout", error);
          new Notice("Could not project the handout. Check the projection window and try again.");
        }
      }));
  }
  const handoutTargets = [...targets].filter(([key]) => manager.hasActiveHandout(key));
  if (handoutTargets.length) menu.addSeparator();
  for (const [key, target] of handoutTargets) {
    menu.addItem(item => item.setTitle(`Stop handout on ${target.label}`).setIcon("x")
      .onClick(async () => {
        try { await manager.stopHandout(key); }
        catch (error) {
          console.error("[HandoutProjection] Could not stop handout", error);
          new Notice("Could not stop the handout. Try closing its projection window.");
        }
      }));
  }
}
