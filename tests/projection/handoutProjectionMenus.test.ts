import { describe, expect, it, vi } from "vitest";
import type { App, Menu } from "obsidian";
import type DndCampaignHubPlugin from "../../src/main";
import type { ScreenInfo } from "../../src/utils/ScreenEnumeration";
import { screenKey } from "../../src/utils/ScreenEnumeration";
import { addHandoutProjectionItems, HandoutMonitorPicker } from "../../src/projection/handoutProjectionMenus";

function element(tag = "div", options: Record<string, unknown> = {}) {
  const children: ReturnType<typeof element>[] = [];
  return {
    tag, text: options.text, children, listeners: {} as Record<string, () => void>,
    empty() { children.length = 0; },
    remove: vi.fn(), setText: vi.fn(),
    createEl(childTag: string, childOptions: Record<string, unknown>) {
      const child = element(childTag, childOptions); children.push(child); return child;
    },
    addEventListener(event: string, listener: () => void) { this.listeners[event] = listener; },
  };
}

vi.mock("obsidian", () => ({
  App: class {}, Menu: class {}, Notice: vi.fn(),
  Modal: class {
    contentEl = element();
    constructor(public app: unknown) {}
    open() { void (this as any).onOpen(); }
    close() { (this as any).onClose(); }
  },
}));

const screen = (label: string, left: number) => ({ label, left, top: 0, width: 1920, height: 1080, isPrimary: left === 0 }) as ScreenInfo;
const table = screen("Table", 0);
const wall = screen("Wall", 1920);

function fixture(managed: ScreenInfo[] = [], live: ScreenInfo[] = []) {
  const manager = {
    getScreens: vi.fn(async () => [table, wall]),
    getLiveProjections: () => live.map(screen => ({ screen })),
    hasActiveHandout: vi.fn((key: string) => key === screenKey(wall) && [...managed, ...live].includes(wall)),
    projectHandout: vi.fn(async () => {}), projectImageSource: vi.fn(async () => {}), stopHandout: vi.fn(async () => {}),
  };
  const plugin = { app: {}, projectionManager: manager, sessionProjectionManager: {
    isActive: () => managed.length > 0,
    getAllScreenStates: () => managed.map(screen => ({ screen, config: { screenLabel: screen.label } })),
  } } as unknown as DndCampaignHubPlugin;
  const items: Array<{ title: string; action: () => unknown }> = [];
  const menu = { addSeparator: vi.fn(), addItem(build: (item: object) => void) {
    const item = { title: "", action: () => {}, setTitle(title: string) { this.title = title; return this; },
      setIcon() { return this; }, onClick(action: () => unknown) { this.action = action; return this; } };
    build(item); items.push(item);
  } };
  return { plugin, manager, menu, items };
}

describe("handout monitor menus", () => {
  it("offers a monitor picker even when no projection session is running", () => {
    const f = fixture();
    addHandoutProjectionItems(f.plugin, f.menu as unknown as Menu, "portrait.png", "image");
    expect(f.items.map(item => item.title)).toEqual(["Project to monitor…"]);
    expect(f.manager.getScreens).not.toHaveBeenCalled();
    expect(f.manager.projectHandout).not.toHaveBeenCalled();
  });

  it("offers both managed and direct projection screens once, with stop actions", async () => {
    const f = fixture([table], [table, wall]);
    addHandoutProjectionItems(f.plugin, f.menu as unknown as Menu, "portrait.png", "image");
    expect(f.items.map(item => item.title)).toEqual(["Project to monitor…", "Project to Table", "Project to Wall", "Stop handout on Wall"]);
    await f.items[2]!.action();
    expect(f.manager.projectHandout).toHaveBeenCalledWith("portrait.png", "image", wall);
    await f.items[3]!.action();
    expect(f.manager.stopHandout).toHaveBeenCalledWith(screenKey(wall));
  });

  it("projects an external rendered image through the same selected screen action", async () => {
    const f = fixture([], [wall]);
    addHandoutProjectionItems(f.plugin, f.menu as unknown as Menu, "", "image", "https://example.com/portrait.jpg", "Portrait");
    await f.items.find(item => item.title === "Project to Wall")!.action();
    expect(f.manager.projectImageSource).toHaveBeenCalledWith("https://example.com/portrait.jpg", "Portrait", wall);
    expect(f.manager.projectHandout).not.toHaveBeenCalled();
  });

  it("lets the DM choose a currently unused monitor", async () => {
    const f = fixture();
    const project = vi.fn(async () => {});
    const picker = new HandoutMonitorPicker({} as App, f.plugin, project);
    await picker.onOpen();
    const buttons = (picker.contentEl as unknown as ReturnType<typeof element>).children.filter(child => child.tag === "button");
    expect(buttons.map(button => button.text)).toEqual(["Table — 1920 × 1080 (primary)", "Wall — 1920 × 1080"]);
    buttons[1]!.listeners.click!();
    expect(project).toHaveBeenCalledWith(wall);
    expect(f.manager.getScreens).toHaveBeenCalledOnce();
  });

  it("enumerates displays in the popout window that initiated projection", async () => {
    const f = fixture();
    const sourceWindow = {} as Window;
    const picker = new HandoutMonitorPicker({} as App, f.plugin, vi.fn(async () => {}), sourceWindow);
    await picker.onOpen();
    expect(f.manager.getScreens).toHaveBeenCalledWith(sourceWindow);
  });

  it("does not populate or project after closing a pending monitor lookup", async () => {
    const f = fixture();
    let finish!: (screens: ScreenInfo[]) => void;
    f.manager.getScreens.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const project = vi.fn(async () => {});
    const picker = new HandoutMonitorPicker({} as App, f.plugin, project);
    const opening = picker.onOpen();
    picker.onClose();
    finish([wall]);
    await opening;
    expect((picker.contentEl as unknown as ReturnType<typeof element>).children).toEqual([]);
    expect(project).not.toHaveBeenCalled();
  });

  it("can stop a standalone image even without a session or battlemap projection", async () => {
    const f = fixture();
    f.manager.hasActiveHandout.mockImplementation(key => key === screenKey(wall));
    const picker = new HandoutMonitorPicker({} as App, f.plugin, vi.fn(async () => {}));
    await picker.onOpen();
    const stop = (picker.contentEl as unknown as ReturnType<typeof element>).children.find(child => child.text === "Stop handout on Wall");
    expect(stop).toBeDefined();
    stop!.listeners.click!();
    expect(f.manager.stopHandout).toHaveBeenCalledWith(screenKey(wall));
  });
});
