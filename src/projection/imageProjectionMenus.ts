import { MarkdownView, Menu, TFile, type App, type Component } from 'obsidian';
import { normalizeImageSource } from './imageSource';
import type { HandoutContentType } from './types';

const IMAGE_EXTENSIONS = new Set(['bmp', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'apng', 'ico']);

function detectHandoutContentType(filePath: string): HandoutContentType | null {
  const ext = /\.([^./]+)$/.exec(filePath)?.[1]?.toLowerCase();
  if (!ext) return null;
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'md') return 'note';
  return null;
}

type ProjectionMenuTarget = {
  contentType: HandoutContentType;
  filePath: string;
} | {
  contentType: 'image';
  imageSource: string;
  label: string;
};

type MenuOwner = Pick<Component, 'register' | 'registerEvent'>;

export function registerHandoutContextMenus(
  app: App,
  owner: MenuOwner,
  primaryDocument: Document,
  addProjectionItems: (menu: Menu, target: ProjectionMenuTarget, originWindow?: Window) => void,
): void {
  const { workspace } = app;
  const documents = new Map<Window, Document>();
  const menusWithProjection = new WeakSet<Menu>();
  let unloaded = false;

  const addOnce = (menu: Menu, target: ProjectionMenuTarget, doc: Document) => {
    if (menusWithProjection.has(menu)) return;
    menusWithProjection.add(menu);
    menu.addSeparator();
    addProjectionItems(menu, target, doc.defaultView ?? undefined);
  };

  const onImageContextMenu = (event: MouseEvent) => {
    const image = getImageElement(event.target);
    if (!image) return;
    const target = resolveProjectedImage(app, image);
    if (!target) return;

    // Obsidian shares the menu for this event with its own link handlers.
    event.preventDefault();
    if (typeof Menu.forEvent === 'function') {
      addOnce(Menu.forEvent(event), target, image.ownerDocument);
    } else {
      const menu = new Menu();
      addOnce(menu, target, image.ownerDocument);
      menu.showAtPosition({ x: event.clientX, y: event.clientY }, image.ownerDocument);
    }
  };

  const attach = (doc: Document) => {
    const win = doc.defaultView;
    if (unloaded || !win || documents.has(win)) return;
    documents.set(win, doc);
    // Live Preview creates a separate editor menu unless the event is canceled
    // before it reaches CodeMirror. Capture also precedes battlemap handlers.
    doc.addEventListener('contextmenu', onImageContextMenu, true);
  };
  const detach = (win: Window) => {
    const doc = documents.get(win);
    doc?.removeEventListener('contextmenu', onImageContextMenu, true);
    documents.delete(win);
  };
  const attachExistingWindows = () => {
    if (unloaded) return;
    workspace.iterateAllLeaves(leaf => attach(leaf.view.containerEl.ownerDocument));
  };

  owner.registerEvent(workspace.on('window-open', (container, win) => attach(container.doc ?? win.document)));
  owner.registerEvent(workspace.on('window-close', (_container, win) => detach(win)));
  const activeDocument = () => workspace.activeLeaf?.view.containerEl.ownerDocument ?? primaryDocument;
  owner.registerEvent(workspace.on('file-menu', (menu, file, _source, leaf) => {
    if (!(file instanceof TFile)) return;
    const contentType = detectHandoutContentType(file.path);
    if (!contentType) return;
    const doc = leaf?.view.containerEl.ownerDocument ?? activeDocument();
    addOnce(menu, { contentType, filePath: file.path }, doc);
  }));
  owner.registerEvent(workspace.on('editor-menu', (menu, _editor, info) => {
    if (!info.file) return;
    const doc = info instanceof MarkdownView ? info.containerEl.ownerDocument : activeDocument();
    addOnce(menu, { contentType: 'note', filePath: info.file.path }, doc);
  }));

  attach(primaryDocument);
  attachExistingWindows();
  workspace.onLayoutReady(attachExistingWindows);
  owner.register(() => {
    unloaded = true;
    for (const win of documents.keys()) detach(win);
  });
}

function getImageElement(target: EventTarget | null): HTMLImageElement | null {
  const element = target as Element | null;
  return element?.localName === 'img' && element.namespaceURI === 'http://www.w3.org/1999/xhtml'
    ? element as HTMLImageElement
    : null;
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function resourceKey(url: string): string {
  return decodePath(url.split(/[?#]/, 1)[0] ?? '').replace(/\\/g, '/');
}

function getVaultImage(app: App, path: string): TFile | null {
  const file = app.vault.getAbstractFileByPath(path);
  return file instanceof TFile && detectHandoutContentType(file.path) === 'image' ? file : null;
}

function resolveResourceImage(app: App, source: string): TFile | null {
  if (!/^[\w+.-]+:\/\//.test(source)) return null;
  const root = resourceKey(app.vault.adapter.getResourcePath('/')).replace(/\/+$/, '') + '/';
  const key = resourceKey(source);
  const matches = (file: TFile) => resourceKey(app.vault.getResourcePath(file)) === key;
  if (key.startsWith(root)) {
    const file = getVaultImage(app, key.slice(root.length));
    if (file && matches(file)) return file;
  }

  // The adapter can return the real path of a symlink outside the normal vault URL prefix.
  const resourceHost = /^[\w+.-]+:\/\/[^/]*/.exec(root)?.[0];
  if (!resourceHost || !key.startsWith(`${resourceHost}/`)) return null;
  return app.vault.getFiles().find(file => detectHandoutContentType(file.path) === 'image' && matches(file)) ?? null;
}

function vaultRelativePath(base: string, path: string): string | null {
  const segments = base.split('/').filter(Boolean);
  for (const segment of path.split('/')) {
    if (segment === '..') {
      if (!segments.length) return null;
      segments.pop();
    } else if (segment && segment !== '.') {
      segments.push(segment);
    }
  }
  return segments.join('/').normalize('NFC');
}

function imageNotePath(app: App, image: HTMLImageElement): string {
  let path = '';
  app.workspace.iterateAllLeaves(leaf => {
    if (!leaf.view.containerEl.contains(image)) return;
    const filePath: unknown = leaf.getViewState().state?.file;
    if (typeof filePath === 'string') path = filePath;
  });
  return path;
}

function resolveRelativeImage(app: App, image: HTMLImageElement, link: string): TFile | null {
  if (!link || /^(?:[\w+.-]+:|[\\/]{2})/.test(link)) return null;
  const path = resourceKey(link);
  const notePath = imageNotePath(app, image);
  const base = notePath.slice(0, Math.max(0, notePath.lastIndexOf('/')));
  const absolute = path.startsWith('/');
  const relative = vaultRelativePath(absolute ? '' : base, path);
  if (!relative) return null;

  const exact = getVaultImage(app, relative);
  if (exact || absolute || /^\.\.?\//.test(path)) return exact;
  const linked = app.metadataCache.getFirstLinkpathDest(path, notePath);
  return linked && detectHandoutContentType(linked.path) === 'image' ? linked : null;
}

function resolveProjectedImage(app: App, image: HTMLImageElement): ProjectionMenuTarget | null {
  const raw = image.getAttribute('src')?.trim() ?? '';
  const displayed = image.currentSrc || image.src || raw;
  const file = displayed ? resolveResourceImage(app, displayed) : null;
  if (file) return { contentType: 'image', filePath: file.path };

  // A srcset candidate can differ from the file named by the fallback src.
  if (!image.currentSrc || image.currentSrc === image.src) {
    const relative = resolveRelativeImage(app, image, raw);
    if (relative) return { contentType: 'image', filePath: relative.path };
    if (!raw) {
      const embed = image.closest('.internal-embed[src]')?.getAttribute('src');
      const embedded = embed ? resolveRelativeImage(app, image, embed) : null;
      if (embedded) return { contentType: 'image', filePath: embedded.path };
    }
  }

  const imageSource = normalizeImageSource(displayed);
  return imageSource ? { contentType: 'image', imageSource, label: image.alt.trim() || image.title.trim() || 'Image' } : null;
}
