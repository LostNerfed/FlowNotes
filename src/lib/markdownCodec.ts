import type { JSONContent } from "@tiptap/react";
import { SEMANTIC_COLORS, type SemanticColor } from "./types";

const DEFAULT_CALLOUT_COLOR: SemanticColor = "blue";
const DEFAULT_CALLOUT_ICON = "💡";

const SEMANTIC_COLOR_SET = new Set<string>(SEMANTIC_COLORS);

type MarkSpec = NonNullable<JSONContent["marks"]>[number];

interface FenceInfo {
  char: "`" | "~";
  length: number;
  language: string | null;
}

function normalizeColor(raw: string | undefined): SemanticColor {
  const candidate = raw?.trim().toLowerCase() ?? "";
  if (SEMANTIC_COLOR_SET.has(candidate)) {
    return candidate as SemanticColor;
  }
  return DEFAULT_CALLOUT_COLOR;
}

function escapeSummary(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function unescapeHtmlBasic(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function parseFenceOpener(line: string): FenceInfo | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[1];
  const rest = match[2];
  const char = marker[0] as "`" | "~";
  if (char === "`" && rest.includes("`")) {
    return null;
  }
  const langToken = rest.trim().split(/\s+/)[0] ?? "";
  return {
    char,
    length: marker.length,
    language: langToken || null,
  };
}

function isFenceCloser(line: string, fence: FenceInfo): boolean {
  const trimmed = line.replace(/^ {0,3}/, "");
  let count = 0;
  while (count < trimmed.length && trimmed[count] === fence.char) {
    count += 1;
  }
  if (count < fence.length) return false;
  return trimmed.slice(count).trim() === "";
}

function extractTaskCalendarMarker(text: string): {
  text: string;
  calUid: string | null;
} {
  const match = /^(.*?)[ \t]*<!--\s*fn-cal:(.+?)\s*-->[ \t]*$/.exec(text);
  if (!match) {
    return { text, calUid: null };
  }
  const uid = match[2].trim();
  if (!uid || uid.includes("-->")) {
    return { text, calUid: null };
  }
  return {
    text: match[1].replace(/[ \t]+$/, ""),
    calUid: uid,
  };
}

function parseEventEmbedLine(line: string): string | null {
  const match = /^\s*<!--\s*fn-event:(.+?)\s*-->\s*$/.exec(line);
  if (!match) return null;
  const uid = match[1].trim();
  if (!uid || uid.includes("-->")) return null;
  return uid;
}

/**
 * Strips `<!-- fn-cal:<uid> -->` task linkage markers outside fenced code
 * blocks while preserving original line endings, task text, code fences,
 * and `<!-- fn-event:<uid> -->` embeds.
 */
export function stripCalendarTaskMarkers(markdown: string): string {
  let fence: FenceInfo | null = null;
  let out = "";
  let pos = 0;

  while (pos < markdown.length) {
    let newlineIdx = markdown.indexOf("\n", pos);
    let crIdx = markdown.indexOf("\r", pos);
    let lineEnd = markdown.length;
    let ending = "";

    if (crIdx !== -1 && (newlineIdx === -1 || crIdx < newlineIdx)) {
      lineEnd = crIdx;
      if (markdown[crIdx + 1] === "\n") {
        ending = "\r\n";
      } else {
        ending = "\r";
      }
    } else if (newlineIdx !== -1) {
      lineEnd = newlineIdx;
      ending = "\n";
    }

    const line = markdown.slice(pos, lineEnd);
    pos = lineEnd + ending.length;

    if (fence) {
      if (isFenceCloser(line, fence)) {
        fence = null;
      }
      out += line + ending;
      continue;
    }

    const opener = parseFenceOpener(line);
    if (opener) {
      fence = opener;
      out += line + ending;
      continue;
    }

    const stripped = line.replace(
      /([ \t]*)<!--\s*fn-cal:(?:(?!-->).)+?\s*-->([ \t]*)/g,
      (full, leadSpace: string, trailSpace: string, offset: number, src: string) => {
        const atStart = offset === 0;
        const atEnd = offset + full.length >= src.length;
        if (atStart || atEnd) return "";
        return leadSpace || trailSpace ? " " : "";
      }
    );
    out += stripped + ending;
  }

  return out;
}

function isHorizontalRule(line: string): boolean {
  return /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line);
}

function isHeading(line: string): { level: 1 | 2 | 3; text: string } | null {
  const match = /^ {0,3}(#{1,6})\s+(.*)$/.exec(line);
  if (!match) return null;
  const rawLevel = match[1].length;
  const level = Math.min(3, Math.max(1, rawLevel)) as 1 | 2 | 3;
  return { level, text: match[2] };
}

function parseLinkDestination(
  text: string,
  openParenIndex: number
): { dest: string; endIndex: number } | null {
  if (text[openParenIndex] !== "(") return null;
  let i = openParenIndex + 1;

  if (text[i] === "<") {
    const closeAngle = text.indexOf(">", i + 1);
    if (closeAngle === -1) return null;
    const dest = text.slice(i + 1, closeAngle);
    const closeParen = text.indexOf(")", closeAngle + 1);
    if (closeParen === -1) return null;
    if (text.slice(closeAngle + 1, closeParen).trim() !== "") return null;
    return { dest, endIndex: closeParen };
  }

  let depth = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      if (depth === 0) {
        return { dest: text.slice(openParenIndex + 1, i), endIndex: i };
      }
      depth -= 1;
    } else if (ch === "\n" || ch === "\r") {
      return null;
    }
    i += 1;
  }
  return null;
}

function parseStandaloneImage(line: string): { src: string; alt: string } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("![")) return null;
  const closeBracket = findMatchingBracket(trimmed, 1);
  if (closeBracket === -1 || trimmed[closeBracket + 1] !== "(") return null;
  const parsedDest = parseLinkDestination(trimmed, closeBracket + 1);
  if (!parsedDest || parsedDest.endIndex !== trimmed.length - 1) return null;
  return {
    alt: trimmed.slice(2, closeBracket),
    src: parsedDest.dest,
  };
}

function findMatchingBracket(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    } else if (ch === "\n") {
      return -1;
    }
  }
  return -1;
}

function isDetailsOpenLine(line: string): boolean {
  return /^\s*<details(?:\s+open(?:=["']?(?:open|true)?["']?)?)?\s*>/i.test(line);
}

function countTagOccurrences(line: string, pattern: RegExp): number {
  const matches = line.match(pattern);
  return matches ? matches.length : 0;
}

function findDetailsBlockEnd(
  lines: string[],
  startIndex: number
): { endIndex: number; foundClose: boolean } {
  let depth = 0;
  let fence: FenceInfo | null = null;

  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence) {
      if (isFenceCloser(line, fence)) {
        fence = null;
      }
      continue;
    }
    const opener = parseFenceOpener(line);
    if (opener) {
      fence = opener;
      continue;
    }

    const opens = countTagOccurrences(line, /<details(?:\s[^>]*)?>/gi);
    const closes = countTagOccurrences(line, /<\/details\s*>/gi);
    depth += opens - closes;
    if (depth <= 0) {
      return { endIndex: i, foundClose: true };
    }
  }

  return { endIndex: lines.length - 1, foundClose: false };
}

function parseDetailsBlock(
  lines: string[],
  startIndex: number
): { node: JSONContent; nextIndex: number } {
  const firstLine = lines[startIndex];
  const openTagMatch = /^\s*<details(\s+open(?:=["']?(?:open|true)?["']?)?)?\s*>/i.exec(
    firstLine
  );
  const open = Boolean(openTagMatch?.[1]);

  const { endIndex, foundClose } = findDetailsBlockEnd(lines, startIndex);
  const chunkLines = lines.slice(startIndex, endIndex + 1);
  let rawInner = chunkLines.join("\n");

  rawInner = rawInner.replace(
    /^\s*<details(?:\s+open(?:=["']?(?:open|true)?["']?)?)?\s*>/i,
    ""
  );
  if (foundClose) {
    rawInner = rawInner.replace(/<\/details\s*>\s*$/i, "");
  }

  let summary = "";
  const summaryMatch = /^\s*<summary>([\s\S]*?)<\/summary>/i.exec(rawInner);
  if (summaryMatch) {
    summary = unescapeHtmlBasic(summaryMatch[1]);
    rawInner = rawInner.slice(summaryMatch[0].length);
  }

  const innerLines = rawInner.replace(/^\n+/, "").replace(/\n+$/, "");
  const content =
    innerLines.length > 0 ? parseBlocks(innerLines.split("\n")) : [];

  return {
    node: {
      type: "toggle",
      attrs: { summary, open },
      content: content.length > 0 ? content : [{ type: "paragraph" }],
    },
    nextIndex: endIndex + 1,
  };
}

type ListKind = "task" | "bullet" | "ordered";

interface ListLineMatch {
  indent: number;
  kind: ListKind;
  checked?: boolean;
  start?: number;
  contentIndent: number;
  text: string;
}

function matchListItem(line: string): ListLineMatch | null {
  const expanded = line.replace(/^\t+/, (tabs) => "  ".repeat(tabs.length));
  const taskMatch = /^(\s*)[-*+]\s+\[([ xX])\](?:\s+(.*)|$)/.exec(expanded);
  if (taskMatch) {
    const indent = taskMatch[1].length;
    return {
      indent,
      kind: "task",
      checked: taskMatch[2].toLowerCase() === "x",
      contentIndent: indent + 2,
      text: taskMatch[3] ?? "",
    };
  }

  const bulletMatch = /^(\s*)[-*+]\s+(.*)$/.exec(expanded);
  if (bulletMatch) {
    const indent = bulletMatch[1].length;
    return {
      indent,
      kind: "bullet",
      contentIndent: indent + 2,
      text: bulletMatch[2],
    };
  }

  const orderedMatch = /^(\s*)(\d+)\.\s+(.*)$/.exec(expanded);
  if (orderedMatch) {
    const indent = orderedMatch[1].length;
    const prefixLen = orderedMatch[0].length - orderedMatch[3].length;
    return {
      indent,
      kind: "ordered",
      start: Number.parseInt(orderedMatch[2], 10),
      contentIndent: Math.max(indent + 2, prefixLen),
      text: orderedMatch[3],
    };
  }

  return null;
}

function dedentLine(line: string, spaces: number): string {
  const expanded = line.replace(/^\t+/, (tabs) => "  ".repeat(tabs.length));
  let removed = 0;
  while (removed < spaces && removed < expanded.length && expanded[removed] === " ") {
    removed += 1;
  }
  return expanded.slice(removed);
}

function parseListBlock(
  lines: string[],
  startIndex: number,
  firstItem: ListLineMatch
): { node: JSONContent; nextIndex: number } {
  const baseIndent = firstItem.indent;
  const kind = firstItem.kind;
  const items: JSONContent[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const item = matchListItem(lines[i]);
    if (!item || item.indent !== baseIndent || item.kind !== kind) {
      break;
    }

    const bodyLines: string[] = [item.text];
    i += 1;

    while (i < lines.length) {
      const nextLine = lines[i];
      if (nextLine.trim() === "") {
        // Peek ahead: keep blank line only if followed by indented continuation
        let peek = i + 1;
        while (peek < lines.length && lines[peek].trim() === "") {
          peek += 1;
        }
        if (peek < lines.length) {
          const expandedPeek = lines[peek].replace(/^\t+/, (t) =>
            "  ".repeat(t.length)
          );
          const leadingSpaces = expandedPeek.length - expandedPeek.trimStart().length;
          if (leadingSpaces > baseIndent) {
            bodyLines.push("");
            i += 1;
            continue;
          }
        }
        break;
      }

      const nextListItem = matchListItem(nextLine);
      if (nextListItem && nextListItem.indent <= baseIndent) {
        break;
      }

      const expandedNext = nextLine.replace(/^\t+/, (t) => "  ".repeat(t.length));
      const leadingSpaces = expandedNext.length - expandedNext.trimStart().length;
      if (leadingSpaces <= baseIndent) {
        break;
      }

      bodyLines.push(dedentLine(nextLine, item.contentIndent));
      i += 1;
    }

    const taskMarker =
      kind === "task"
        ? extractTaskCalendarMarker(bodyLines[0])
        : { text: bodyLines[0], calUid: null };
    const firstInline = parseInline(taskMarker.text);
    const firstBlocks = splitInlineImagesToBlocks("paragraph", firstInline);
    const normalizedFirstBlocks =
      firstBlocks.length === 0
        ? [{ type: "paragraph" }]
        : firstBlocks[0].type === "paragraph"
          ? firstBlocks
          : [{ type: "paragraph" }, ...firstBlocks];

    const restContent =
      bodyLines.length > 1 ? parseBlocks(bodyLines.slice(1)) : [];
    const itemContent = [...normalizedFirstBlocks, ...restContent];

    if (kind === "task") {
      items.push({
        type: "taskItem",
        attrs: {
          checked: Boolean(item.checked),
          ...(taskMarker.calUid ? { calUid: taskMarker.calUid } : {}),
        },
        content: itemContent,
      });
    } else {
      items.push({
        type: "listItem",
        content: itemContent,
      });
    }
  }

  if (kind === "task") {
    return { node: { type: "taskList", content: items }, nextIndex: i };
  }
  if (kind === "ordered") {
    const start = firstItem.start ?? 1;
    const node: JSONContent =
      start !== 1
        ? { type: "orderedList", attrs: { start }, content: items }
        : { type: "orderedList", content: items };
    return { node, nextIndex: i };
  }
  return { node: { type: "bulletList", content: items }, nextIndex: i };
}

function isBlockStart(line: string): boolean {
  return (
    line.trim() === "" ||
    parseFenceOpener(line) !== null ||
    isDetailsOpenLine(line) ||
    /^ {0,3}>/.test(line) ||
    isHorizontalRule(line) ||
    isHeading(line) !== null ||
    parseEventEmbedLine(line) !== null ||
    parseStandaloneImage(line) !== null ||
    matchListItem(line) !== null
  );
}

function parseQuoteOrCallout(
  lines: string[],
  startIndex: number
): { node: JSONContent; nextIndex: number } {
  const quoteLines: string[] = [];
  let i = startIndex;
  while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
    quoteLines.push(lines[i].replace(/^ {0,3}> ?/, ""));
    i += 1;
  }

  const headerMatch = /^\[!callout(?:\|([^|\]]*))?(?:\|([^\]]*))?\]\s*$/i.exec(
    quoteLines[0] ?? ""
  );
  if (headerMatch) {
    const color = normalizeColor(headerMatch[1]);
    const rawIcon = headerMatch[2]?.trim();
    const icon = rawIcon ? rawIcon : DEFAULT_CALLOUT_ICON;
    const content = parseBlocks(quoteLines.slice(1));
    return {
      node: {
        type: "callout",
        attrs: { color, icon },
        content: content.length > 0 ? content : [{ type: "paragraph" }],
      },
      nextIndex: i,
    };
  }

  const content = parseBlocks(quoteLines);
  return {
    node: {
      type: "blockquote",
      content: content.length > 0 ? content : [{ type: "paragraph" }],
    },
    nextIndex: i,
  };
}

function trimBoundaryWhitespace(
  nodes: JSONContent[],
  trimStart: boolean,
  trimEnd: boolean
): JSONContent[] {
  const result = nodes.map((n) => (n.type === "text" ? { ...n } : n));
  if (trimStart) {
    while (result.length > 0 && result[0].type === "text") {
      const next = (result[0].text ?? "").replace(/^[ \t]+/, "");
      if (next.length === 0) {
        result.shift();
      } else {
        result[0].text = next;
        break;
      }
    }
  }
  if (trimEnd) {
    while (result.length > 0 && result[result.length - 1].type === "text") {
      const last = result[result.length - 1];
      const next = (last.text ?? "").replace(/[ \t]+$/, "");
      if (next.length === 0) {
        result.pop();
      } else {
        last.text = next;
        break;
      }
    }
  }
  return result;
}

function splitInlineImagesToBlocks(
  firstBlockType: "paragraph" | "heading",
  inlineNodes: JSONContent[],
  headingLevel?: 1 | 2 | 3
): JSONContent[] {
  if (!inlineNodes.some((n) => n.type === "image")) {
    const merged = coalesceInlineNodes(inlineNodes);
    if (firstBlockType === "heading") {
      const node: JSONContent = {
        type: "heading",
        attrs: { level: headingLevel ?? 1 },
      };
      if (merged.length > 0) node.content = merged;
      return [node];
    }
    return merged.length > 0
      ? [{ type: "paragraph", content: merged }]
      : [{ type: "paragraph" }];
  }

  const blocks: JSONContent[] = [];
  let chunk: JSONContent[] = [];
  let sawImage = false;
  let emittedHeading = false;

  const flushChunk = (trailingImage: boolean) => {
    const trimmed = trimBoundaryWhitespace(chunk, sawImage, trailingImage);
    chunk = [];
    const merged = coalesceInlineNodes(trimmed);
    const hasMeaningfulContent = merged.some(
      (n) => n.type !== "text" || (n.text ?? "").length > 0
    );
    if (!hasMeaningfulContent) return;

    if (firstBlockType === "heading" && !emittedHeading) {
      emittedHeading = true;
      blocks.push({
        type: "heading",
        attrs: { level: headingLevel ?? 1 },
        content: merged,
      });
    } else {
      blocks.push({
        type: "paragraph",
        content: merged,
      });
    }
  };

  for (const node of inlineNodes) {
    if (node.type === "image") {
      flushChunk(true);
      sawImage = true;
      blocks.push({
        type: "image",
        attrs: {
          src: String(node.attrs?.src ?? ""),
          alt: String(node.attrs?.alt ?? ""),
        },
      });
    } else {
      chunk.push(node);
    }
  }

  flushChunk(false);
  return blocks;
}

function parseParagraphLines(lines: string[]): JSONContent[] {
  const inlineContent: JSONContent[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const hasHardBreak =
      i < lines.length - 1 && (rawLine.endsWith("\\") || rawLine.endsWith("  "));
    const lineText = hasHardBreak
      ? rawLine.endsWith("\\")
        ? rawLine.slice(0, -1)
        : rawLine.slice(0, -2)
      : rawLine;

    inlineContent.push(...parseInline(lineText));
    if (hasHardBreak) {
      inlineContent.push({ type: "hardBreak" });
    } else if (i < lines.length - 1) {
      inlineContent.push({ type: "text", text: " " });
    }
  }

  return splitInlineImagesToBlocks("paragraph", inlineContent);
}

function parseBlocks(lines: string[]): JSONContent[] {
  const blocks: JSONContent[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const fence = parseFenceOpener(line);
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        if (isFenceCloser(lines[i], fence)) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      const codeText = codeLines.join("\n");
      const node: JSONContent = {
        type: "codeBlock",
        attrs: { language: fence.language },
      };
      if (codeText.length > 0) {
        node.content = [{ type: "text", text: codeText }];
      }
      blocks.push(node);
      continue;
    }

    if (isDetailsOpenLine(line)) {
      const { node, nextIndex } = parseDetailsBlock(lines, i);
      blocks.push(node);
      i = nextIndex;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      const { node, nextIndex } = parseQuoteOrCallout(lines, i);
      blocks.push(node);
      i = nextIndex;
      continue;
    }

    if (isHorizontalRule(line)) {
      blocks.push({ type: "horizontalRule" });
      i += 1;
      continue;
    }

    const heading = isHeading(line);
    if (heading) {
      const content = parseInline(heading.text);
      blocks.push(
        ...splitInlineImagesToBlocks("heading", content, heading.level)
      );
      i += 1;
      continue;
    }

    const eventEmbedUid = parseEventEmbedLine(line);
    if (eventEmbedUid) {
      blocks.push({
        type: "calendarEventEmbed",
        attrs: { uid: eventEmbedUid },
      });
      i += 1;
      continue;
    }

    const standaloneImg = parseStandaloneImage(line);
    if (standaloneImg) {
      blocks.push({
        type: "image",
        attrs: { src: standaloneImg.src, alt: standaloneImg.alt },
      });
      i += 1;
      continue;
    }

    const listItem = matchListItem(line);
    if (listItem) {
      const { node, nextIndex } = parseListBlock(lines, i, listItem);
      blocks.push(node);
      i = nextIndex;
      continue;
    }

    const paragraphLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockStart(lines[i])) {
      paragraphLines.push(lines[i]);
      i += 1;
    }
    blocks.push(...parseParagraphLines(paragraphLines));
  }

  return blocks;
}

function marksEqual(a: MarkSpec[] | undefined, b: MarkSpec[] | undefined): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  if (lenA === 0) return true;
  for (let i = 0; i < lenA; i += 1) {
    if (a![i].type !== b![i].type) return false;
    if (JSON.stringify(a![i].attrs ?? null) !== JSON.stringify(b![i].attrs ?? null)) {
      return false;
    }
  }
  return true;
}

function coalesceInlineNodes(nodes: JSONContent[]): JSONContent[] {
  const result: JSONContent[] = [];
  for (const node of nodes) {
    if (node.type === "text" && (!node.text || node.text.length === 0)) {
      continue;
    }
    const prev = result[result.length - 1];
    if (
      prev &&
      prev.type === "text" &&
      node.type === "text" &&
      marksEqual(prev.marks, node.marks)
    ) {
      prev.text = `${prev.text ?? ""}${node.text ?? ""}`;
    } else {
      result.push(node);
    }
  }
  return result;
}

function appendMark(nodes: JSONContent[], mark: MarkSpec): JSONContent[] {
  return nodes.map((node) => {
    if (node.type !== "text") return node;
    const existing = node.marks ?? [];
    if (existing.some((m) => m.type === mark.type)) return node;
    return { ...node, marks: [...existing, mark] };
  });
}

function findInlineCodeClose(
  text: string,
  startAfterTicks: number,
  tickCount: number
): number {
  let i = startAfterTicks;
  while (i < text.length) {
    if (text[i] === "`") {
      let run = 0;
      while (i + run < text.length && text[i + run] === "`") {
        run += 1;
      }
      if (run === tickCount) {
        return i;
      }
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function findDelimiterClose(
  text: string,
  startIndex: number,
  delimiter: string
): number {
  let i = startIndex;
  while (i <= text.length - delimiter.length) {
    if (text[i] === "`") {
      let tickCount = 0;
      while (i + tickCount < text.length && text[i + tickCount] === "`") {
        tickCount += 1;
      }
      const codeClose = findInlineCodeClose(text, i + tickCount, tickCount);
      if (codeClose !== -1) {
        i = codeClose + tickCount;
        continue;
      }
      i += tickCount;
      continue;
    }
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text.startsWith(delimiter, i)) {
      if (delimiter === "*" && text[i + 1] === "*") {
        i += 2;
        continue;
      }
      if (delimiter === "**" && text[i + 2] === "*") {
        i += 1;
        continue;
      }
      if (delimiter === "_" && text[i + 1] === "_") {
        i += 2;
        continue;
      }
      if (delimiter === "__" && text[i + 2] === "_") {
        i += 1;
        continue;
      }
      if (delimiter === "_" && isWordChar(text[i + 1])) {
        i += 1;
        continue;
      }
      if (i > startIndex) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
}

function findClosingTag(
  text: string,
  startIndex: number,
  tagName: string
): { contentEnd: number; tagEnd: number } | null {
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?>`, "gi");
  const closeRe = new RegExp(`</${tagName}\\s*>`, "gi");
  let depth = 1;
  let i = startIndex;

  while (i < text.length) {
    openRe.lastIndex = i;
    closeRe.lastIndex = i;
    const nextOpen = openRe.exec(text);
    const nextClose = closeRe.exec(text);
    if (!nextClose) return null;

    if (nextOpen && nextOpen.index < nextClose.index) {
      depth += 1;
      i = nextOpen.index + nextOpen[0].length;
    } else {
      depth -= 1;
      if (depth === 0) {
        return {
          contentEnd: nextClose.index,
          tagEnd: nextClose.index + nextClose[0].length,
        };
      }
      i = nextClose.index + nextClose[0].length;
    }
  }
  return null;
}

function parseInline(text: string): JSONContent[] {
  const nodes: JSONContent[] = [];
  let buffer = "";
  let i = 0;

  const flush = () => {
    if (buffer.length > 0) {
      nodes.push({ type: "text", text: buffer });
      buffer = "";
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Inline code span
    if (ch === "`") {
      let tickCount = 0;
      while (i + tickCount < text.length && text[i + tickCount] === "`") {
        tickCount += 1;
      }
      const closeIndex = findInlineCodeClose(text, i + tickCount, tickCount);
      if (closeIndex !== -1) {
        let codeText = text.slice(i + tickCount, closeIndex);
        if (
          codeText.length >= 2 &&
          codeText.startsWith(" ") &&
          codeText.endsWith(" ") &&
          codeText.trim().length > 0
        ) {
          codeText = codeText.slice(1, -1);
        }
        flush();
        nodes.push({ type: "text", text: codeText, marks: [{ type: "code" }] });
        i = closeIndex + tickCount;
        continue;
      }
      buffer += text.slice(i, i + tickCount);
      i += tickCount;
      continue;
    }

    // WikiLink: [[target]] or [[target|alias]]
    if (ch === "[" && text[i + 1] === "[") {
      let j = i + 2;
      let closeIdx = -1;
      while (j + 1 < text.length) {
        if (text[j] === "\n" || text[j] === "\r") break;
        if (text[j] === "[" && text[j + 1] === "[") break;
        if (text[j] === "]" && text[j + 1] === "]") {
          closeIdx = j;
          break;
        }
        j += 1;
      }
      if (closeIdx !== -1) {
        const inner = text.slice(i + 2, closeIdx);
        const pipeIdx = inner.indexOf("|");
        const target = (pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)).trim();
        const rawAlias = pipeIdx === -1 ? null : inner.slice(pipeIdx + 1).trim();
        const alias = rawAlias && rawAlias.length > 0 ? rawAlias : null;
        if (target.length > 0) {
          flush();
          nodes.push({
            type: "wikiLink",
            attrs: { target, alias },
          });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // Inline image: ![alt](src)
    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = findMatchingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const parsedDest = parseLinkDestination(text, closeBracket + 1);
        if (parsedDest) {
          flush();
          nodes.push({
            type: "image",
            attrs: {
              src: parsedDest.dest,
              alt: text.slice(i + 2, closeBracket),
            },
          });
          i = parsedDest.endIndex + 1;
          continue;
        }
      }
    }

    // Markdown link: [text](href)
    if (ch === "[") {
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const parsedDest = parseLinkDestination(text, closeBracket + 1);
        if (parsedDest) {
          const innerText = text.slice(i + 1, closeBracket);
          flush();
          const children = parseInline(innerText);
          nodes.push(
            ...appendMark(children, {
              type: "link",
              attrs: { href: parsedDest.dest },
            })
          );
          i = parsedDest.endIndex + 1;
          continue;
        }
      }
    }

    // HTML inline tags: <br>, <u>, <mark>, <span style="color: ...">
    if (ch === "<") {
      const brMatch = /^<br\s*\/?>/i.exec(text.slice(i));
      if (brMatch) {
        flush();
        nodes.push({ type: "hardBreak" });
        i += brMatch[0].length;
        continue;
      }

      if (/^<u>/i.test(text.slice(i))) {
        const openLen = 3;
        const closing = findClosingTag(text, i + openLen, "u");
        if (closing) {
          flush();
          const inner = parseInline(text.slice(i + openLen, closing.contentEnd));
          nodes.push(...appendMark(inner, { type: "underline" }));
          i = closing.tagEnd;
          continue;
        }
      }

      if (/^<em>/i.test(text.slice(i))) {
        const openLen = 4;
        const closing = findClosingTag(text, i + openLen, "em");
        if (closing) {
          flush();
          const inner = parseInline(text.slice(i + openLen, closing.contentEnd));
          nodes.push(...appendMark(inner, { type: "italic" }));
          i = closing.tagEnd;
          continue;
        }
      }

      if (/^<strong>/i.test(text.slice(i))) {
        const openLen = 8;
        const closing = findClosingTag(text, i + openLen, "strong");
        if (closing) {
          flush();
          const inner = parseInline(text.slice(i + openLen, closing.contentEnd));
          nodes.push(...appendMark(inner, { type: "bold" }));
          i = closing.tagEnd;
          continue;
        }
      }

      const markOpen = /^<mark(?:\s+([^>]*))?>/i.exec(text.slice(i));
      if (markOpen) {
        const attrsStr = markOpen[1] ?? "";
        const closing = findClosingTag(text, i + markOpen[0].length, "mark");
        if (closing) {
          const dataColor = /data-color=["']([^"']+)["']/i.exec(attrsStr)?.[1];
          const styleColor = /background-color\s*:\s*([^;"']+)/i.exec(attrsStr)?.[1]?.trim();
          const color = dataColor || styleColor;
          flush();
          const inner = parseInline(
            text.slice(i + markOpen[0].length, closing.contentEnd)
          );
          nodes.push(
            ...appendMark(
              inner,
              color ? { type: "highlight", attrs: { color } } : { type: "highlight" }
            )
          );
          i = closing.tagEnd;
          continue;
        }
      }

      const spanOpen = /^<span\s+style=["']\s*color\s*:\s*([^;"']+)\s*;?\s*["']\s*>/i.exec(
        text.slice(i)
      );
      if (spanOpen) {
        const closing = findClosingTag(text, i + spanOpen[0].length, "span");
        if (closing) {
          flush();
          const inner = parseInline(
            text.slice(i + spanOpen[0].length, closing.contentEnd)
          );
          nodes.push(
            ...appendMark(inner, {
              type: "textStyle",
              attrs: { color: spanOpen[1].trim() },
            })
          );
          i = closing.tagEnd;
          continue;
        }
      }
    }

    // Bold+Italic: ***text***
    if (text.startsWith("***", i)) {
      const closeIndex = findDelimiterClose(text, i + 3, "***");
      if (closeIndex !== -1) {
        flush();
        const inner = parseInline(text.slice(i + 3, closeIndex));
        nodes.push(
          ...appendMark(appendMark(inner, { type: "italic" }), { type: "bold" })
        );
        i = closeIndex + 3;
        continue;
      }
    }

    // Bold: **text** or __text__
    if (text.startsWith("**", i) || text.startsWith("__", i)) {
      const delim = text.slice(i, i + 2);
      const closeIndex = findDelimiterClose(text, i + 2, delim);
      if (closeIndex !== -1) {
        flush();
        const inner = parseInline(text.slice(i + 2, closeIndex));
        nodes.push(...appendMark(inner, { type: "bold" }));
        i = closeIndex + 2;
        continue;
      }
    }

    // Strike: ~~text~~
    if (text.startsWith("~~", i)) {
      const closeIndex = findDelimiterClose(text, i + 2, "~~");
      if (closeIndex !== -1) {
        flush();
        const inner = parseInline(text.slice(i + 2, closeIndex));
        nodes.push(...appendMark(inner, { type: "strike" }));
        i = closeIndex + 2;
        continue;
      }
    }

    // Italic: *text* or _text_ (avoid splitting snake_case identifiers)
    if (ch === "*" || (ch === "_" && !isWordChar(text[i - 1]))) {
      const closeIndex = findDelimiterClose(text, i + 1, ch);
      if (closeIndex !== -1) {
        flush();
        const inner = parseInline(text.slice(i + 1, closeIndex));
        nodes.push(...appendMark(inner, { type: "italic" }));
        i = closeIndex + 1;
        continue;
      }
    }

    // Backslash escape
    if (ch === "\\" && i + 1 < text.length) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }

    buffer += ch;
    i += 1;
  }

  flush();
  return coalesceInlineNodes(nodes);
}

/**
 * Parses FlowNotes Markdown into a TipTap `JSONContent` document.
 */
export function markdownToTipTapDoc(markdown: string): JSONContent {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (normalized.trim() === "") {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }

  const content = parseBlocks(normalized.split("\n"));
  return {
    type: "doc",
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}

function wrapWithCodeBackticks(text: string): string {
  let maxRun = 0;
  let current = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "`") {
      current += 1;
      if (current > maxRun) maxRun = current;
    } else {
      current = 0;
    }
  }
  const fence = "`".repeat(maxRun + 1);
  if (text.startsWith("`") || text.endsWith("`")) {
    return `${fence} ${text} ${fence}`;
  }
  return `${fence}${text}${fence}`;
}

type ItalicDelimiter = "*" | "_" | "em";

function markWrapper(
  mark: MarkSpec,
  italicDelimiter: ItalicDelimiter = "*"
): [string, string] {
  switch (mark.type) {
    case "bold":
      return ["**", "**"];
    case "italic":
      if (italicDelimiter === "em") {
        return ["<em>", "</em>"];
      }
      return [italicDelimiter, italicDelimiter];
    case "strike":
      return ["~~", "~~"];
    case "underline":
      return ["<u>", "</u>"];
    case "link": {
      const href = String(mark.attrs?.href ?? "");
      return ["[", `](${href})`];
    }
    case "highlight": {
      const color = mark.attrs?.color;
      if (typeof color === "string" && color.trim().length > 0) {
        return [`<mark data-color="${escapeHtmlAttr(color)}">`, "</mark>"];
      }
      return ["<mark>", "</mark>"];
    }
    case "textStyle": {
      const color = mark.attrs?.color;
      if (typeof color === "string" && color.trim().length > 0) {
        return [`<span style="color: ${escapeHtmlAttr(color)}">`, "</span>"];
      }
      return ["", ""];
    }
    default:
      return ["", ""];
  }
}

const MARK_ORDER = new Map<string, number>([
  ["link", 1],
  ["textStyle", 2],
  ["highlight", 3],
  ["underline", 4],
  ["strike", 5],
  ["bold", 6],
  ["italic", 7],
]);

function markKey(mark: MarkSpec): string {
  return `${mark.type}:${JSON.stringify(mark.attrs ?? null)}`;
}

function sortOuterMarks(marks: MarkSpec[]): MarkSpec[] {
  return [...marks]
    .filter((m) => m.type !== "code")
    .sort((a, b) => (MARK_ORDER.get(a.type) ?? 99) - (MARK_ORDER.get(b.type) ?? 99));
}

function getNextOuterMarkKeys(
  nodes: JSONContent[],
  currentIndex: number
): Set<string> {
  for (let i = currentIndex + 1; i < nodes.length; i += 1) {
    const next = nodes[i];
    if (next.type !== "text") return new Set();
    if ((next.text ?? "").length === 0) continue;
    return new Set(sortOuterMarks(next.marks ?? []).map(markKey));
  }
  return new Set();
}

function willItalicCloseRightBeforeBold(
  nodes: JSONContent[],
  startIndex: number
): boolean {
  for (let i = startIndex + 1; i < nodes.length; i += 1) {
    const next = nodes[i];
    if (next.type !== "text") return false;
    if ((next.text ?? "").length === 0) continue;
    const outer = sortOuterMarks(next.marks ?? []);
    if (!outer.some((m) => m.type === "italic")) {
      return outer.some((m) => m.type === "bold");
    }
  }
  return false;
}

function hasSeparatedItalicInSameBold(
  nodes: JSONContent[],
  startIndex: number
): boolean {
  const hasMark = (node: JSONContent, markType: string) =>
    sortOuterMarks(node.marks ?? []).some((m) => m.type === markType);

  let sawGap = false;
  for (let i = startIndex + 1; i < nodes.length; i += 1) {
    const next = nodes[i];
    if (next.type !== "text") break;
    if ((next.text ?? "").length === 0) continue;
    if (!hasMark(next, "bold")) break;
    if (!hasMark(next, "italic")) {
      sawGap = true;
    } else if (sawGap) {
      return true;
    }
  }

  sawGap = false;
  for (let i = startIndex - 1; i >= 0; i -= 1) {
    const prev = nodes[i];
    if (prev.type !== "text") break;
    if ((prev.text ?? "").length === 0) continue;
    if (!hasMark(prev, "bold")) break;
    if (!hasMark(prev, "italic")) {
      sawGap = true;
    } else if (sawGap) {
      return true;
    }
  }

  return false;
}

function getNextCharAfterItalicClose(
  nodes: JSONContent[],
  startIndex: number
): string {
  const hasItalic = (node: JSONContent) =>
    sortOuterMarks(node.marks ?? []).some((m) => m.type === "italic");

  let lastItalicIndex = startIndex;
  for (let i = startIndex + 1; i < nodes.length; i += 1) {
    const next = nodes[i];
    if (next.type !== "text") return "";
    if ((next.text ?? "").length === 0) continue;
    if (!hasItalic(next)) {
      const prevKeys = new Set(
        sortOuterMarks(nodes[lastItalicIndex].marks ?? [])
          .filter((m) => m.type !== "italic")
          .map(markKey)
      );
      const nextOuter = sortOuterMarks(next.marks ?? []);
      const newlyOpened = nextOuter.find((m) => !prevKeys.has(markKey(m)));
      if (newlyOpened) {
        const [prefix] = markWrapper(newlyOpened);
        return prefix[0] ?? "";
      }
      return (next.text ?? "")[0] ?? "";
    }
    lastItalicIndex = i;
  }
  return "";
}

function chooseItalicDelimiter(
  nodes: JSONContent[],
  index: number,
  out: string,
  closedSuffix: string,
  boldAlreadyOpen: boolean,
  boldOpensInside: boolean
): ItalicDelimiter {
  const needsNonStar =
    closedSuffix.endsWith("*") ||
    boldOpensInside ||
    (!boldAlreadyOpen && willItalicCloseRightBeforeBold(nodes, index)) ||
    (boldAlreadyOpen && hasSeparatedItalicInSameBold(nodes, index));

  if (!needsNonStar) {
    return "*";
  }

  const prevChar = out.length > 0 ? out[out.length - 1] : "";
  const nextChar = getNextCharAfterItalicClose(nodes, index);
  if (isWordChar(prevChar) || isWordChar(nextChar)) {
    return "em";
  }
  return "_";
}

interface OpenMarkEntry {
  key: string;
  close: string;
}

function serializeInline(nodes: JSONContent[] | undefined): string {
  if (!nodes || nodes.length === 0) return "";

  const openMarks: OpenMarkEntry[] = [];
  let out = "";

  const closeFrom = (depth: number): string => {
    let closed = "";
    while (openMarks.length > depth) {
      closed += openMarks.pop()!.close;
    }
    out += closed;
    return closed;
  };

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (node.type === "wikiLink") {
      closeFrom(0);
      const target = String(node.attrs?.target ?? "");
      const alias = node.attrs?.alias;
      out +=
        typeof alias === "string" && alias.length > 0
          ? `[[${target}|${alias}]]`
          : `[[${target}]]`;
      continue;
    }
    if (node.type === "hardBreak") {
      closeFrom(0);
      out += "\\\n";
      continue;
    }
    if (node.type === "image") {
      closeFrom(0);
      const alt = String(node.attrs?.alt ?? "");
      const src = String(node.attrs?.src ?? "");
      out += `![${alt}](${src})`;
      continue;
    }
    if (node.type !== "text") {
      continue;
    }

    const rawText = node.text ?? "";
    if (rawText.length === 0) continue;

    const marks = node.marks ?? [];
    const hasCode = marks.some((m) => m.type === "code");
    const targetOuter = sortOuterMarks(marks);
    const targetKeys = new Set(targetOuter.map(markKey));

    // Keep the longest prefix of already-open marks that remain active on this node.
    let keepDepth = 0;
    while (
      keepDepth < openMarks.length &&
      targetKeys.has(openMarks[keepDepth].key)
    ) {
      keepDepth += 1;
    }

    const closedSuffix = closeFrom(keepDepth);
    const keptKeys = new Set(openMarks.map((entry) => entry.key));
    const nextKeys = getNextOuterMarkKeys(nodes, index);

    // Open marks that continue into the next text node first so shared runs stay nested cleanly.
    const toOpen = targetOuter
      .filter((mark) => !keptKeys.has(markKey(mark)))
      .sort((a, b) => {
        const aContinues = nextKeys.has(markKey(a)) ? 0 : 1;
        const bContinues = nextKeys.has(markKey(b)) ? 0 : 1;
        if (aContinues !== bContinues) return aContinues - bContinues;
        return (MARK_ORDER.get(a.type) ?? 99) - (MARK_ORDER.get(b.type) ?? 99);
      });

    for (let i = 0; i < toOpen.length; i += 1) {
      const mark = toOpen[i];
      let italicDelim: ItalicDelimiter = "*";
      if (mark.type === "italic") {
        const boldAlreadyOpen = openMarks.some((entry) =>
          entry.key.startsWith("bold:")
        );
        const boldOpensInside = toOpen
          .slice(i + 1)
          .some((later) => later.type === "bold");
        italicDelim = chooseItalicDelimiter(
          nodes,
          index,
          out,
          closedSuffix,
          boldAlreadyOpen,
          boldOpensInside
        );
      }
      const [prefix, suffix] = markWrapper(mark, italicDelim);
      if (prefix || suffix) {
        openMarks.push({ key: markKey(mark), close: suffix });
        out += prefix;
      }
    }

    out += hasCode ? wrapWithCodeBackticks(rawText) : rawText;
  }

  closeFrom(0);
  return out;
}

function pickCodeFence(code: string): string {
  let maxRun = 2;
  const matches = code.match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length;
    }
  }
  return "`".repeat(maxRun + 1);
}

function serializeListItemContent(
  children: JSONContent[] | undefined,
  marker: string,
  firstLineSuffix = ""
): string {
  if (!children || children.length === 0) {
    return firstLineSuffix ? `${marker}${firstLineSuffix}` : marker.trimEnd();
  }
  const [first, ...rest] = children;
  const firstLine =
    first.type === "paragraph"
      ? serializeInline(first.content)
      : serializeBlock(first);
  const head = firstLineSuffix
    ? firstLine.length > 0
      ? `${marker}${firstLine} ${firstLineSuffix}`
      : `${marker}${firstLineSuffix}`
    : firstLine.length > 0
      ? `${marker}${firstLine}`
      : marker.trimEnd();

  if (rest.length === 0) return head;

  const indent = "  ";
  const tail = rest
    .map((child) => {
      const rendered = serializeBlock(child);
      return rendered
        .split("\n")
        .map((line) => (line.length > 0 ? `${indent}${line}` : ""))
        .join("\n");
    })
    .join("\n\n");

  const separator =
    rest[0].type === "bulletList" ||
    rest[0].type === "orderedList" ||
    rest[0].type === "taskList"
      ? "\n"
      : "\n\n";
  return `${head}${separator}${tail}`;
}

function serializeBlock(node: JSONContent): string {
  switch (node.type) {
    case "paragraph":
      return serializeInline(node.content);

    case "heading": {
      const rawLevel = Number(node.attrs?.level ?? 1);
      const level = Math.min(3, Math.max(1, rawLevel));
      const text = serializeInline(node.content);
      return text.length > 0 ? `${"#".repeat(level)} ${text}` : "#".repeat(level);
    }

    case "bulletList":
      return (node.content ?? [])
        .map((item) => serializeListItemContent(item.content, "- "))
        .join("\n");

    case "orderedList": {
      const start = Number(node.attrs?.start ?? 1);
      return (node.content ?? [])
        .map((item, idx) =>
          serializeListItemContent(item.content, `${start + idx}. `)
        )
        .join("\n");
    }

    case "taskList":
      return (node.content ?? [])
        .map((item) => {
          const checked = Boolean(item.attrs?.checked);
          const calUid =
            typeof item.attrs?.calUid === "string"
              ? item.attrs.calUid.trim()
              : "";
          return serializeListItemContent(
            item.content,
            checked ? "- [x] " : "- [ ] ",
            calUid ? `<!-- fn-cal:${calUid} -->` : ""
          );
        })
        .join("\n");

    case "calendarEventEmbed": {
      const uid =
        typeof node.attrs?.uid === "string" ? node.attrs.uid.trim() : "";
      return uid ? `<!-- fn-event:${uid} -->` : "";
    }

    case "codeBlock": {
      const language =
        typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const code = (node.content ?? []).map((child) => child.text ?? "").join("");
      const fence = pickCodeFence(code);
      if (code.length === 0) {
        return `${fence}${language}\n${fence}`;
      }
      return `${fence}${language}\n${code}\n${fence}`;
    }

    case "blockquote": {
      const inner = serializeBlocks(node.content);
      return inner
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
    }

    case "callout": {
      const color = normalizeColor(
        typeof node.attrs?.color === "string" ? node.attrs.color : undefined
      );
      const rawIcon =
        typeof node.attrs?.icon === "string" ? node.attrs.icon.trim() : "";
      const icon = rawIcon || DEFAULT_CALLOUT_ICON;
      const header = `> [!callout|${color}|${icon}]`;
      const inner = serializeBlocks(node.content);
      if (!inner) return header;
      const body = inner
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
      return `${header}\n${body}`;
    }

    case "toggle": {
      const summary = escapeSummary(String(node.attrs?.summary ?? ""));
      const openAttr = node.attrs?.open ? " open" : "";
      const inner = serializeBlocks(node.content);
      if (!inner) {
        return `<details${openAttr}><summary>${summary}</summary>\n\n</details>`;
      }
      return `<details${openAttr}><summary>${summary}</summary>\n\n${inner}\n\n</details>`;
    }

    case "horizontalRule":
      return "---";

    case "image": {
      const alt = String(node.attrs?.alt ?? "");
      const src = String(node.attrs?.src ?? "");
      return `![${alt}](${src})`;
    }

    default:
      if (node.content) {
        return serializeBlocks(node.content);
      }
      return node.text ?? "";
  }
}

function serializeBlocks(blocks: JSONContent[] | undefined): string {
  if (!blocks || blocks.length === 0) return "";
  return blocks.map(serializeBlock).join("\n\n");
}

/**
 * Serializes a TipTap `JSONContent` document back into FlowNotes Markdown.
 */
export function tipTapDocToMarkdown(doc: JSONContent): string {
  const blocks = doc.type === "doc" ? doc.content : [doc];
  if (!blocks || blocks.length === 0) return "";
  if (
    blocks.length === 1 &&
    blocks[0].type === "paragraph" &&
    (!blocks[0].content || blocks[0].content.length === 0)
  ) {
    return "";
  }
  return serializeBlocks(blocks);
}
