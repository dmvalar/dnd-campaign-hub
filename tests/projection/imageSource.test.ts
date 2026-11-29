import { describe, expect, it } from 'vitest';
import { getImageSourceLabel, normalizeImageSource } from '../../src/projection/imageSource';

describe('projectable image sources', () => {
  it.each([
    'http://example.test/portrait',
    'https://example.test/portrait?size=large#face',
    'data:image/png;base64,AA==',
    'data:image/svg+xml;charset=utf-8,%3Csvg%20/%3E',
    'blob:https://example.test/40d45c54-5ba8-4d86-b6b0-9e9bc639be80',
    'blob:app://obsidian.md/40d45c54-5ba8-4d86-b6b0-9e9bc639be80',
    'blob:null/40d45c54-5ba8-4d86-b6b0-9e9bc639be80',
  ])('accepts %s', source => {
    expect(normalizeImageSource(source)).toBe(source);
  });

  it.each([
    '', 'https://', 'images/portrait.png', 'file:///C:/portrait.png', 'app://obsidian.md/portrait.png',
    'javascript:alert(1)', 'data:text/html,body', 'data:image/,body', 'data:image/png;base64,',
    'blob:id', 'blob:https://example.test/', 'blob:null/',
  ])('rejects %s', source => {
    expect(normalizeImageSource(source)).toBeUndefined();
  });

  it('bounds captions and replaces source URLs with a generic image label', () => {
    expect(getImageSourceLabel(' Portrait ')).toBe('Portrait');
    expect(getImageSourceLabel('A'.repeat(1000))).toHaveLength(100);
    expect(getImageSourceLabel('https://example.test/portrait?secret=xyz')).toBe('Image');
  });
});
