import { describe, expect, it, vi } from 'vitest';
import { HandoutProjectionView } from '../../src/projection/HandoutProjectionView';

class FakeElement extends EventTarget {
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  src = '';
  alt = '';

  constructor(readonly tag: string, readonly options: { cls?: string; text?: string } = {}) {
    super();
  }

  empty() {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
  }

  addClass() {}

  createEl(tag: string, options?: { cls?: string; text?: string }) {
    const child = new FakeElement(tag, options);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  createDiv(options?: { cls?: string; text?: string }) {
    return this.createEl('div', options);
  }

  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter(child => child !== this);
      this.parentElement = null;
    }
  }
}

vi.mock('obsidian', () => ({
  ItemView: class {
    app = { vault: { adapter: { getResourcePath: vi.fn((path: string) => `app://obsidian.md/${path}`) }, on: vi.fn() } };
    containerEl = new FakeElement('div');

    constructor() {
      this.containerEl.createDiv();
      this.containerEl.createDiv();
    }

    async setState() {}
    registerEvent() {}
  },
  MarkdownRenderer: class {},
  MarkdownView: class {},
}));

function makeView() {
  const view = new HandoutProjectionView({} as any, {} as any);
  const getContent = () => (view.containerEl as unknown as FakeElement).children[1]!.children[0]!;
  return { view, getContent };
}

const result = { history: false };

describe('rendered image handouts', () => {
  it('restores an image without a vault path and switches to a vault image', async () => {
    const { view, getContent } = makeView();
    const state = {
      filePath: '', contentType: 'image' as const, imageSource: 'blob:app://obsidian.md/portrait', label: 'Portrait',
    };
    await view.setState(state, result);
    await view.onOpen();

    const projectedImage = getContent().children[0]!;
    expect(projectedImage).toMatchObject({ tag: 'img', src: state.imageSource, alt: 'Portrait' });
    expect(view.app.vault.adapter.getResourcePath).not.toHaveBeenCalled();
    expect(view.getState()).toEqual(state);
    expect(view.getDisplayText()).toBe('Portrait');

    const vaultState = { filePath: 'handouts/letter.png', contentType: 'image' as const };
    await view.setState(vaultState, result);
    projectedImage.dispatchEvent(new Event('error'));
    expect(view.app.vault.adapter.getResourcePath).toHaveBeenCalledWith(vaultState.filePath);
    expect(getContent().children).toHaveLength(1);
    expect(getContent().children[0]).toMatchObject({ tag: 'img', src: 'app://obsidian.md/handouts/letter.png' });
    expect(view.getState()).toEqual(vaultState);
    expect(view.getDisplayText()).toBe('Handout Projection');
  });

  it('shows a fallback if the browser cannot load an image', async () => {
    const { view, getContent } = makeView();
    await view.onOpen();
    await view.setState({ imageSource: 'https://example.test/missing.png' }, result);
    getContent().children[0]!.dispatchEvent(new Event('error'));
    expect(getContent().children).toHaveLength(1);
    expect(getContent().children[0]!.options.text).toBe('Could not load image');
  });
});
