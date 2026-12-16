const blankLine = /^[ \t]*$/;
const literalBlockDelimiters = [
  { open: /^ {0,3}<!\[CDATA\[/, close: /\]\]>/ },
  { open: /^ {0,3}<\?/, close: /\?>/ },
  { open: /^ {0,3}<![A-Z]/i, close: />/ },
  { open: /^ {0,3}<\/?[a-z][\w-]*(?=[ \t/>]|$)/i, close: blankLine },
];

type CommentEnd = "-->" | "%%";

function findOpenComment(line: string, end?: CommentEnd): CommentEnd | undefined {
  const commentStarts = /<!--|%%/g;
  let offset = 0;
  while (true) {
    if (end) {
      const closing = line.indexOf(end, offset);
      if (closing === -1) return end;
      offset = closing + end.length;
    }
    commentStarts.lastIndex = offset;
    const opening = commentStarts.exec(line);
    if (!opening) return undefined;
    end = opening[0] === "<!--" ? "-->" : "%%";
    offset = commentStarts.lastIndex;
  }
}

function hasMapId(source: string, mapId: string): boolean {
  try {
    const config: unknown = JSON.parse(source);
    return config !== null && typeof config === "object" && !Array.isArray(config)
      && Object.prototype.hasOwnProperty.call(config, "mapId")
      && (config as { mapId: unknown }).mapId === mapId;
  } catch {
    return false;
  }
}

export interface StandaloneCodeBlock {
  language: string;
  start: number;
  bodyStart: number;
  bodyEnd: number;
  end: number;
  source: string;
}

export function* standaloneCodeBlocks(document: string): Generator<StandaloneCodeBlock> {
  const lines = /([^\r\n]*)(?:\r\n|[\r\n]|$)/g;
  const start = document.startsWith("\uFEFF") ? 1 : 0;
  lines.lastIndex = start;

  let fence: { marker: string; start: number; bodyStart: number; language: string } | undefined;
  let literalEnd: RegExp | undefined;
  let commentEnd: CommentEnd | undefined;
  let listIndent = 0;
  let match: RegExpExecArray | null;

  while ((match = lines.exec(document)) && match[0]) {
    const line = match[1]!;
    if (literalEnd) {
      if (literalEnd.test(line)) literalEnd = undefined;
      continue;
    }
    if (commentEnd) {
      commentEnd = findOpenComment(line, commentEnd);
      continue;
    }
    if (listIndent) {
      const indent = /^[ \t]*/.exec(line)![0];
      if (indent.length >= listIndent || indent.includes("\t") || blankLine.test(line)) continue;
      listIndent = 0;
    }

    const delimiter = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
    if (fence) {
      if (!delimiter) continue;
      const [, indent, marker, info] = delimiter;
      if (marker![0] !== fence.marker[0] || marker!.length < fence.marker.length || !blankLine.test(info!)) continue;

      if (!indent && fence.language) {
        yield {
          language: fence.language, start: fence.start, bodyStart: fence.bodyStart,
          bodyEnd: match.index, end: match.index + line.length,
          source: document.slice(fence.bodyStart, match.index),
        };
      }
      fence = undefined;
      continue;
    }

    if (match.index === start && /^---[ \t]*$/.test(line)) {
      literalEnd = /^---[ \t]*$/;
      continue;
    }

    if (delimiter) {
      const [, indent, marker, info] = delimiter;
      if (marker![0] === "`" && info!.includes("`")) continue;
      fence = {
        marker: marker!,
        start: match.index,
        bodyStart: lines.lastIndex,
        // Track indented fences as context and restrict edits to standalone fences.
        language: indent ? "" : info!.trim(),
      };
      continue;
    }

    // A fence on a list marker line is opaque through its indented continuation.
    const listMarker = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+(?=`{3,}|~{3,})/.exec(line);
    if (listMarker) {
      listIndent = listMarker[0].length;
      continue;
    }

    const rawTag = /^ {0,3}<(pre|script|style|textarea)(?=[ \t/>]|$)/i.exec(line);
    if (rawTag) {
      const close = new RegExp(`</${rawTag[1]}[ \\t]*>`, "i");
      if (!close.test(line)) literalEnd = close;
      continue;
    }

    commentEnd = findOpenComment(line);
    if (commentEnd) continue;

    const literal = literalBlockDelimiters.find(({ open }) => open.test(line));
    if (literal && !literal.close.test(line)) literalEnd = literal.close;
  }

}

export function removeMapCodeBlocks(document: string, mapId: string): string {
  if (!mapId) return document;
  let preservedFrom = 0;
  const preserved: string[] = [];
  for (const block of standaloneCodeBlocks(document)) {
    if (block.language !== "dnd-map" || !hasMapId(block.source, mapId)) continue;
    preserved.push(document.slice(preservedFrom, block.start));
    preservedFrom = block.end;
  }
  preserved.push(document.slice(preservedFrom));
  return preserved.join("");
}
