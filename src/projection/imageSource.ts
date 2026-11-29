/** Validate a rendered image URL before using it in a projection window. */
export function normalizeImageSource(source: string): string | undefined {
  const value = source.trim();
  if (/^data:/i.test(value)) {
    const comma = value.indexOf(',');
    if (comma < 0 || comma === value.length - 1) return undefined;
    const mediaType = value.slice(0, comma);
    return /^data:image\/[a-z0-9!#$&^_.+-]+(?:;[^\s,;]+)*$/i.test(mediaType) ? value : undefined;
  }

  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    if (url.protocol === 'blob:') {
      // Blob URLs from opaque origins use "null". Obsidian can also create
      // them from its app origin. URL alone accepts invalid forms like blob:id.
      if (/^null\/[^/\s]+$/.test(url.pathname)) return url.href;
      const originUrl = new URL(url.pathname);
      const validOrigin = ['http:', 'https:', 'app:'].includes(originUrl.protocol) && originUrl.hostname;
      if (validOrigin && /^\/[^/\s]+$/.test(originUrl.pathname)) return url.href;
    }
  } catch {
    // Malformed URL.
  }
  return undefined;
}

export function getImageSourceLabel(label?: string): string {
  const caption = label?.trim();
  if (!caption || /^(?:https?:|data:|blob:)/i.test(caption)) return 'Image';
  return caption.slice(0, 100);
}
