import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Menu, TFile, type App, type Component, type EventRef } from 'obsidian';
import { registerHandoutContextMenus } from '../../src/projection/imageProjectionMenus';

vi.mock('obsidian', () => {
  const menus = new WeakMap<MouseEvent, Menu>();
  return {
    MarkdownView: class {},
    TFile: class {},
    Menu: class {
      static get forEvent() {
        return (event: MouseEvent) => {
          event.preventDefault();
          let menu = menus.get(event);
          if (!menu) {
            menu = new this() as unknown as Menu;
            menus.set(event, menu);
          }
          return menu;
        };
      }

      addSeparator = vi.fn();
      showAtPosition = vi.fn();
    },
  };
});

class TestDocument {
  private capture = new Set<(event: MouseEvent) => void>();
  private bubble = new Set<(event: MouseEvent) => void>();
  private Image = class {};
  readonly defaultView: Window = { document: this } as unknown as Window;

  addEventListener = vi.fn((_type: string, listener: (event: MouseEvent) => void, capture: boolean) => {
    (capture ? this.capture : this.bubble).add(listener);
  });
  removeEventListener = vi.fn((_type: string, listener: (event: MouseEvent) => void, capture: boolean) => {
    (capture ? this.capture : this.bubble).delete(listener);
  });

  image(src: string, options: { currentSrc?: string; parent?: string; alt?: string; namespace?: string } = {}) {
    return Object.assign(new this.Image(), {
      localName: 'img',
      namespaceURI: options.namespace ?? 'http://www.w3.org/1999/xhtml',
      ownerDocument: this,
      alt: options.alt ?? '',
      title: '',
      getAttribute: (name: string) => name === 'src' ? src : null,
      closest: (selector: string) => options.parent && selector === '.internal-embed[src]'
        ? { getAttribute: () => options.parent }
        : null,
      src: src ? new URL(src, 'app://obsidian.md/').href : '',
      currentSrc: options.currentSrc ?? '',
    });
  }

  rightClick(target: object, nativeHandler?: (event: MouseEvent) => void): MouseEvent {
    const event: MouseEvent = {
      target,
      eventPhase: Event.CAPTURING_PHASE,
      clientX: 20,
      clientY: 80,
      defaultPrevented: false,
      preventDefault: vi.fn(() => { Object.defineProperty(event, 'defaultPrevented', { value: true, configurable: true }); }),
    } as unknown as MouseEvent;
    for (const listener of this.capture) listener(event);
    Object.defineProperty(event, 'eventPhase', { value: Event.AT_TARGET, configurable: true });
    if (!event.defaultPrevented) nativeHandler?.(event);
    Object.defineProperty(event, 'eventPhase', { value: Event.BUBBLING_PHASE, configurable: true });
    for (const listener of this.bubble) listener(event);
    Object.defineProperty(event, 'eventPhase', { value: Event.NONE, configurable: true });
    return event;
  }
}

function file(path: string): TFile {
  return Object.assign(new TFile(), { path });
}

function resourcePath(path: string): string {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `app://vault/C:/Vault/${path === '/' ? '' : encoded}?version=2`;
}

function fixture(files: TFile[] = []) {
  const primary = new TestDocument();
  const addProjectionItems = vi.fn();
  const lists = new Map<string, Array<(...args: any[]) => void>>();
  const ready: Array<() => void> = [];
  const teardown: Array<() => void> = [];
  const owner: Pick<Component, 'registerEvent' | 'register'> = {
    register: cleanup => teardown.push(cleanup),
    registerEvent: event => teardown.push(event as unknown as () => void),
  };
  type TestLeaf = {
    view: { containerEl: { ownerDocument: TestDocument; contains: (element: { ownerDocument: TestDocument }) => boolean } };
    getViewState: () => { state: { file: string } };
  };
  const leaves: TestLeaf[] = [];
  const workspace = {
    activeLeaf: null as TestLeaf | null,
    on(name: string, callback: (...args: any[]) => void): EventRef {
      const callbacks = lists.get(name) ?? [];
      callbacks.push(callback);
      lists.set(name, callbacks);
      return (() => callbacks.splice(callbacks.indexOf(callback), 1)) as unknown as EventRef;
    },
    iterateAllLeaves(callback: (leaf: TestLeaf) => void) {
      leaves.forEach(callback);
    },
    onLayoutReady: (callback: () => void) => ready.push(callback),
  };
  const getFiles = vi.fn(() => files);
  const getFirstLinkpathDest = vi.fn((_path: string, _from: string): TFile | null => null);
  const app = {
    workspace,
    vault: {
      getFiles,
      getAbstractFileByPath: (path: string) => files.find(file => file.path === path) ?? null,
      adapter: { getResourcePath: resourcePath },
      getResourcePath: (file: TFile) => resourcePath(file.path),
    },
    metadataCache: { getFirstLinkpathDest },
  } as unknown as App;

  return {
    primary,
    getFiles,
    getFirstLinkpathDest,
    addProjectionItems,
    register: () => registerHandoutContextMenus(app, owner, primary as unknown as Document, addProjectionItems),
    unload: () => teardown.forEach(cleanup => cleanup()),
    layoutReady: () => ready.forEach(callback => callback()),
    emit(name: string, ...args: unknown[]) {
      lists.get(name)?.forEach(callback => callback(...args));
    },
    addLeaf(ownerDocument: TestDocument, path: string, active = false) {
      const leaf = {
        view: { containerEl: { ownerDocument, contains: (el: { ownerDocument: TestDocument }) => el.ownerDocument === ownerDocument } },
        getViewState: () => ({ state: { file: path } }),
      };
      leaves.push(leaf);
      if (active) workspace.activeLeaf = leaf;
      return leaf;
    },
  };
}

describe('handout image context menus', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('registers once in the main window and in popouts before and after layout', () => {
    const source = resourcePath('Art/Guard.avif');
    const f = fixture([file('Art/Guard.avif')]);
    const existing = new TestDocument();
    const restored = new TestDocument();
    const opened = new TestDocument();
    f.addLeaf(existing, 'Notes/Guard.md');
    f.addLeaf(existing, 'Notes/Another tab.md');
    f.register();
    f.addLeaf(restored, 'Notes/Restored.md');
    f.layoutReady();
    f.emit('window-open', { doc: opened }, opened.defaultView);
    f.emit('window-open', { doc: opened }, opened.defaultView);

    for (const doc of [f.primary, existing, restored, opened]) {
      expect(doc.addEventListener).toHaveBeenCalledTimes(1);
      const event = doc.rightClick(doc.image(source));
      expect(event.preventDefault).toHaveBeenCalled();
      expect(f.addProjectionItems).toHaveBeenLastCalledWith(expect.any(Menu), {
        contentType: 'image', filePath: 'Art/Guard.avif',
      }, doc.defaultView);
    }
    expect(f.addProjectionItems).toHaveBeenCalledTimes(4);
  });

  it('removes listeners when a popout closes and when the plugin unloads', () => {
    const f = fixture([file('Guard.png')]);
    const popout = new TestDocument();
    const restored = new TestDocument();
    f.register();
    f.emit('window-open', { doc: popout }, popout.defaultView);
    f.emit('window-close', {}, popout.defaultView);
    expect(popout.removeEventListener).toHaveBeenCalledTimes(1);
    popout.rightClick(popout.image(resourcePath('Guard.png')));

    f.unload();
    expect(f.primary.removeEventListener).toHaveBeenCalledTimes(1);
    f.primary.rightClick(f.primary.image(resourcePath('Guard.png')));
    f.addLeaf(restored, 'Notes/Guard.md');
    f.layoutReady();
    expect(restored.addEventListener).not.toHaveBeenCalled();
    expect(f.addProjectionItems).not.toHaveBeenCalled();
  });

  it('matches the rendered vault URL without confusing duplicate basenames or decoding away filename characters', () => {
    const expected = 'Token Art/Guard #2%.png';
    const f = fixture([file('Guard #2%.png'), file('Other/Guard #2%.png'), file(expected)]);
    f.register();
    f.primary.rightClick(f.primary.image(`${resourcePath(expected)}#fragment`));
    expect(f.addProjectionItems).toHaveBeenCalledWith(expect.any(Menu), {
      contentType: 'image', filePath: expected,
    }, f.primary.defaultView);
    expect(f.getFiles).not.toHaveBeenCalled();
  });

  it('resolves relative images against the clicked note instead of the active note', () => {
    const f = fixture([file('Notes/Art/Guard #2.png'), file('Other/Art/Guard #2.png'), file('Art/Guard #2.png')]);
    const popout = new TestDocument();
    f.addLeaf(f.primary, 'Other/Goblin.md', true);
    f.addLeaf(popout, 'Notes/Tokens/Guard.md');
    f.register();
    popout.rightClick(popout.image('../Art/Guard%20%232.png?version=3#frame'));
    expect(f.addProjectionItems).toHaveBeenCalledWith(expect.any(Menu), {
      contentType: 'image', filePath: 'Notes/Art/Guard #2.png',
    }, popout.defaultView);
  });

  it('uses source-aware Obsidian link resolution for a rendered embed without an assigned URL', () => {
    const f = fixture();
    const popout = new TestDocument();
    f.addLeaf(popout, 'Notes/Guard.md');
    f.getFirstLinkpathDest.mockReturnValue(file('Assets/Guard Art.webp'));
    f.register();
    popout.rightClick(popout.image('', { parent: 'Guard%20Art.webp' }));
    expect(f.getFirstLinkpathDest).toHaveBeenCalledWith('Guard Art.webp', 'Notes/Guard.md');
    expect(f.addProjectionItems).toHaveBeenCalledWith(expect.any(Menu), {
      contentType: 'image', filePath: 'Assets/Guard Art.webp',
    }, popout.defaultView);
  });

  it('projects the selected srcset candidate and never treats an external URL as a vault path', () => {
    const f = fixture([file('Art/Guard.png')]);
    f.register();
    f.primary.rightClick(f.primary.image(resourcePath('Art/Guard.png'), {
      currentSrc: 'https://example.com/Art/Guard.png?width=1200', alt: 'Town guard',
    }));
    expect(f.addProjectionItems).toHaveBeenCalledWith(expect.any(Menu), {
      contentType: 'image', imageSource: 'https://example.com/Art/Guard.png?width=1200', label: 'Town guard',
    }, f.primary.defaultView);
    expect(f.getFiles).not.toHaveBeenCalled();
  });

  it.each(['data:image/png;base64,AA==', 'blob:app://obsidian.md/123'])('adds the image action for %s', source => {
    const f = fixture();
    f.register();
    f.primary.rightClick(f.primary.image(source));
    expect(f.addProjectionItems).toHaveBeenCalledWith(expect.any(Menu), {
      contentType: 'image', imageSource: source, label: 'Image',
    }, f.primary.defaultView);
  });

  it('keeps unrelated and unsupported sources out of the projection menu', () => {
    const f = fixture([file('Guard.png')]);
    f.register();
    for (const element of [
      { localName: 'div' },
      f.primary.image('file:///Outside/Guard.png'),
      f.primary.image('javascript:alert(1)'),
      f.primary.image('data:text/plain,guard'),
      f.primary.image('../../Guard.png'),
      f.primary.image(resourcePath('Guard.png'), { namespace: 'http://www.w3.org/2000/svg' }),
    ]) {
      expect(f.primary.rightClick(element).preventDefault).not.toHaveBeenCalled();
    }
    expect(f.addProjectionItems).not.toHaveBeenCalled();
  });

  it('adds one image action to the native link menu even if the link points to a note', () => {
    const source = resourcePath('Art/Guard.png');
    const f = fixture([file('Art/Guard.png')]);
    f.register();
    f.primary.rightClick(f.primary.image(source), event => {
      f.emit('file-menu', Menu.forEvent(event), file('Linked note.md'), 'link-context-menu');
    });
    expect(f.addProjectionItems).toHaveBeenCalledExactlyOnceWith(expect.any(Menu), {
      contentType: 'image', filePath: 'Art/Guard.png',
    }, f.primary.defaultView);
  });

  it('projects the clicked Live Preview image from the native editor menu and preserves the note action elsewhere', () => {
    const f = fixture([file('Guard.png')]);
    const popout = new TestDocument();
    f.addLeaf(popout, 'Guard.md', true);
    f.register();

    const nativeHandler = vi.fn(() => f.emit('editor-menu', new Menu(), {}, { file: file('Guard.md') }));
    const imageEvent = popout.rightClick(popout.image(resourcePath('Guard.png')), nativeHandler);
    expect(nativeHandler).not.toHaveBeenCalled();
    expect(f.addProjectionItems).toHaveBeenCalledExactlyOnceWith(Menu.forEvent(imageEvent), {
      contentType: 'image', filePath: 'Guard.png',
    }, popout.defaultView);

    const noteMenu = new Menu();
    popout.rightClick({ localName: 'p' }, () => {
      f.emit('editor-menu', noteMenu, {}, { file: file('Guard.md') });
    });
    expect(f.addProjectionItems).toHaveBeenLastCalledWith(noteMenu, {
      contentType: 'note', filePath: 'Guard.md',
    }, popout.defaultView);
  });

  it('opens the fallback menu in the clicked popout on older Obsidian versions', () => {
    vi.spyOn(Menu, 'forEvent', 'get').mockReturnValue(undefined as never);
    const f = fixture([file('Guard.png')]);
    const popout = new TestDocument();
    f.addLeaf(popout, 'Notes/Guard.md');
    f.register();

    const event = popout.rightClick(popout.image(resourcePath('Guard.png')));
    const [menu] = f.addProjectionItems.mock.calls[0] ?? [];
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(menu.showAtPosition).toHaveBeenCalledWith({ x: 20, y: 80 }, popout);
  });

  it('keeps file and tab menu support for handouts and passes the originating window', () => {
    const f = fixture();
    const popout = new TestDocument();
    const leaf = f.addLeaf(popout, 'Guard.avif');
    f.register();

    for (const [path, contentType] of [['Guard.avif', 'image'], ['Rules.pdf', 'pdf'], ['Guard.md', 'note']]) {
      const menu = new Menu();
      f.emit('file-menu', menu, file(path!), 'tab-header', leaf);
      expect(f.addProjectionItems).toHaveBeenLastCalledWith(menu, { contentType, filePath: path }, popout.defaultView);
    }
    f.emit('file-menu', new Menu(), file('Unsupported.txt'), 'tab-header', leaf);
    expect(f.addProjectionItems).toHaveBeenCalledTimes(3);
  });
});
