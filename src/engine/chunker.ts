import { createHash } from "node:crypto";

export interface Chunk {
  index: number;
  content: string;
  page: number;
  startChar: number;
  tokenCount: number;
  headerBreadcrumb: string;
}

export interface ChunkConfig {
  chunkSize: number;
  chunkOverlap: number;
  minTokens: number;
}

interface HeaderItem {
  level: number;
  text: string;
}

interface ParsedBlock {
  kind: "heading" | "code" | "table" | "paragraph";
  text: string;
  startChar: number;
  level?: number;
  headingText?: string;
}

interface ChunkUnit {
  text: string;
  startChar: number;
  tokens: number;
  separator: "\n\n" | " ";
  isHeading?: boolean;
  isAtomic?: boolean;
  isOverlap?: boolean;
  breadcrumb: string;
}

const FRONTMATTER_STRIP_RE = /^(?:\uFEFF)?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;
const HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;
const TABLE_SEP_RE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/;
const TABLE_SINGLE_COL_SEP_RE = /^[ \t]*\|[ \t]*:?-{3,}:?[ \t]*\|[ \t]*$/;

export const DEFAULT_CHUNK_SIZE = 512;
export const DEFAULT_CHUNK_OVERLAP = 128;
export const DEFAULT_MIN_CHUNK_TOKENS = 32;
export const MIN_CONFIGURED_CHUNK_SIZE = 64;
export const MAX_CONFIGURED_CHUNK_SIZE = 4096;

export function defaultChunkConfig(): ChunkConfig {
  return {
    chunkSize: DEFAULT_CHUNK_SIZE,
    chunkOverlap: DEFAULT_CHUNK_OVERLAP,
    minTokens: DEFAULT_MIN_CHUNK_TOKENS,
  };
}

export function resolveChunkConfig(rawSize?: string, rawOverlap?: string): ChunkConfig {
  const defaults = defaultChunkConfig();
  let chunkSize = defaults.chunkSize;
  if (rawSize && rawSize.trim()) {
    const parsed = Number.parseInt(rawSize.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      chunkSize = Math.max(MIN_CONFIGURED_CHUNK_SIZE, Math.min(MAX_CONFIGURED_CHUNK_SIZE, parsed));
    }
  }
  let chunkOverlap = defaults.chunkOverlap;
  if (rawOverlap && rawOverlap.trim()) {
    const parsed = Number.parseInt(rawOverlap.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      chunkOverlap = parsed;
    }
  }
  chunkOverlap = Math.max(0, Math.min(chunkOverlap, Math.floor(chunkSize * 0.5)));
  const minTokens = Math.min(defaults.minTokens, Math.max(1, Math.floor(chunkSize / 4)));
  return { chunkSize, chunkOverlap, minTokens };
}

export async function loadChunkConfig(
  configReader?: { getConfig?: (key: string) => Promise<string> } | null,
): Promise<ChunkConfig> {
  if (!configReader || typeof configReader.getConfig !== "function") {
    return defaultChunkConfig();
  }
  try {
    const [rawSize, rawOverlap] = await Promise.all([
      configReader.getConfig("chunk_size").catch(() => ""),
      configReader.getConfig("chunk_overlap").catch(() => ""),
    ]);
    return resolveChunkConfig(rawSize, rawOverlap);
  } catch {
    return defaultChunkConfig();
  }
}

export function isCJK(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x3040 && code <= 0x309f) ||
    (code >= 0x30a0 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

/**
 * Language-aware token estimator:
 * - CJK characters: 1.5 tokens/char
 * - Non-CJK characters: 0.25 tokens/char (~1 token per 4 chars)
 * Always returns at least 1 for backwards compatibility.
 */
export function estimateTokens(text: string): number {
  if (!text) return 1;
  let total = 0;
  for (const ch of text) {
    total += isCJK(ch) ? 1.5 : 0.25;
  }
  return Math.max(1, Math.floor(total));
}

export function stripYamlFrontmatter(text: string): { body: string; bodyStartChar: number } {
  const match = FRONTMATTER_STRIP_RE.exec(text);
  if (!match) return { body: text, bodyStartChar: 0 };
  const bodyStartChar = match[0].length;
  return { body: text.slice(bodyStartChar), bodyStartChar };
}

/**
 * Build contextual text by prepending `[Title] Section > Breadcrumb` before chunk content.
 * Used for both vector embeddings and materialized FTS tsvectors while keeping `chunk.content` clean.
 */
export function formatContextualChunkText(
  title: string,
  headerBreadcrumb: string,
  content: string,
): string {
  const cleanTitle = title.trim();
  const cleanBreadcrumb = headerBreadcrumb.trim();
  const cleanContent = content.trim();
  const prefixParts: string[] = [];
  if (cleanTitle) prefixParts.push(`[${cleanTitle}]`);
  if (cleanBreadcrumb) prefixParts.push(cleanBreadcrumb);
  const prefix = prefixParts.join(" ");
  if (!prefix) return cleanContent;
  if (!cleanContent) return prefix;
  return `${prefix}\n${cleanContent}`;
}

export function computeChunkContentHash(contextualText: string): string {
  return createHash("sha256").update(contextualText, "utf8").digest("hex");
}

interface RawLine {
  text: string;
  startChar: number;
}

function splitLinesWithOffsets(body: string, bodyStartChar: number): RawLine[] {
  const lines: RawLine[] = [];
  let pos = 0;
  while (pos < body.length) {
    const nl = body.indexOf("\n", pos);
    const end = nl === -1 ? body.length : nl + 1;
    const raw = body.slice(pos, end);
    const text = raw.endsWith("\r\n")
      ? raw.slice(0, -2)
      : raw.endsWith("\n")
        ? raw.slice(0, -1)
        : raw;
    lines.push({ text, startChar: bodyStartChar + pos });
    pos = end;
  }
  return lines;
}

function firstNonWsOffset(line: RawLine): number {
  const leading = line.text.length - line.text.trimStart().length;
  return line.startChar + leading;
}

function isTableStart(lines: RawLine[], index: number): boolean {
  const header = lines[index]?.text ?? "";
  const sep = lines[index + 1]?.text ?? "";
  if (!header.includes("|") || !sep) return false;
  if (TABLE_SEP_RE.test(sep)) return true;
  if (TABLE_SINGLE_COL_SEP_RE.test(sep) && header.trim().startsWith("|")) return true;
  return false;
}

function parseMarkdownBlocks(body: string, bodyStartChar: number): ParsedBlock[] {
  const lines = splitLinesWithOffsets(body, bodyStartChar);
  const blocks: ParsedBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.text.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Fenced code block (``` or ~~~)
    const fenceMatch = FENCE_OPEN_RE.exec(line.text);
    if (fenceMatch) {
      const fence = fenceMatch[1]!;
      const info = fenceMatch[2] ?? "";
      const fenceChar = fence[0]!;
      if (!(fenceChar === "`" && info.includes("`"))) {
        const startChar = firstNonWsOffset(line);
        const fenceLines: string[] = [line.text];
        const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fence.length},}[ \\t]*$`);
        i += 1;
        while (i < lines.length) {
          const cur = lines[i]!;
          fenceLines.push(cur.text);
          i += 1;
          if (closeRe.test(cur.text)) break;
        }
        blocks.push({
          kind: "code",
          text: fenceLines.join("\n").trim(),
          startChar,
        });
        continue;
      }
    }

    // 2. ATX Heading
    const headingMatch = HEADING_RE.exec(line.text);
    if (headingMatch) {
      blocks.push({
        kind: "heading",
        text: trimmed,
        startChar: firstNonWsOffset(line),
        level: headingMatch[1]!.length,
        headingText: (headingMatch[2] ?? "").trim(),
      });
      i += 1;
      continue;
    }

    // 3. GFM Table
    if (isTableStart(lines, i)) {
      const startChar = firstNonWsOffset(line);
      const tableLines: string[] = [line.text, lines[i + 1]!.text];
      i += 2;
      while (i < lines.length) {
        const cur = lines[i]!;
        const curTrim = cur.text.trim();
        if (!curTrim || !cur.text.includes("|")) break;
        if (FENCE_OPEN_RE.test(cur.text) || HEADING_RE.test(cur.text)) break;
        tableLines.push(cur.text);
        i += 1;
      }
      blocks.push({
        kind: "table",
        text: tableLines.join("\n").trim(),
        startChar,
      });
      continue;
    }

    // 4. Regular paragraph (contiguous non-blank lines until blank/heading/fence/table)
    const startChar = firstNonWsOffset(line);
    const paraLines: string[] = [line.text];
    i += 1;
    while (i < lines.length) {
      const cur = lines[i]!;
      const curTrim = cur.text.trim();
      if (!curTrim) break;
      const nextFence = FENCE_OPEN_RE.exec(cur.text);
      if (nextFence && !(nextFence[1]![0] === "`" && (nextFence[2] ?? "").includes("`"))) break;
      if (HEADING_RE.test(cur.text)) break;
      if (isTableStart(lines, i)) break;
      paraLines.push(cur.text);
      i += 1;
    }
    blocks.push({
      kind: "paragraph",
      text: paraLines.join("\n").trim(),
      startChar,
    });
  }

  return blocks;
}

interface SentenceSegment {
  text: string;
  startChar: number;
}

function splitSentencesWithOffsets(text: string, baseStartChar: number): SentenceSegment[] {
  if (!text.trim()) return [];
  const segments: SentenceSegment[] = [];
  const delimRe = /[。！？\n]|[.!?](?=\s|$)/g;
  let cursor = 0;

  const pushSlice = (rawSlice: string, sliceOffset: number) => {
    const leadingWs = rawSlice.length - rawSlice.trimStart().length;
    const trimmed = rawSlice.trim();
    if (!trimmed) return;
    const runes = [...trimmed];
    if (runes.length > 10000) {
      let charOffset = 0;
      for (let j = 0; j < runes.length; j += 5000) {
        const sub = runes.slice(j, j + 5000).join("");
        segments.push({ text: sub, startChar: baseStartChar + sliceOffset + leadingWs + charOffset });
        charOffset += sub.length;
      }
    } else {
      segments.push({ text: trimmed, startChar: baseStartChar + sliceOffset + leadingWs });
    }
  };

  for (const match of text.matchAll(delimRe)) {
    const end = (match.index ?? 0) + match[0].length;
    pushSlice(text.slice(cursor, end), cursor);
    cursor = end;
  }
  if (cursor < text.length) {
    pushSlice(text.slice(cursor), cursor);
  }
  return segments;
}

export function splitSentences(text: string): string[] {
  return splitSentencesWithOffsets(text, 0).map((s) => s.text);
}

function splitOversizedSegment(seg: SentenceSegment, maxTokens: number): SentenceSegment[] {
  if (estimateTokens(seg.text) <= maxTokens) return [seg];
  const out: SentenceSegment[] = [];
  const chars = [...seg.text];
  let acc = "";
  let accTokens = 0;
  let segStart = seg.startChar;
  let consumedUtf16 = 0;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    const chCost = isCJK(ch) ? 1.5 : 0.25;
    if (acc.length > 0 && Math.floor(accTokens + chCost) > maxTokens) {
      const trimmed = acc.trim();
      if (trimmed) {
        const leading = acc.length - acc.trimStart().length;
        out.push({ text: trimmed, startChar: segStart + leading });
      }
      segStart = seg.startChar + consumedUtf16;
      acc = "";
      accTokens = 0;
    }
    acc += ch;
    accTokens += chCost;
    consumedUtf16 += ch.length;
  }

  const tail = acc.trim();
  if (tail) {
    const leading = acc.length - acc.trimStart().length;
    out.push({ text: tail, startChar: segStart + leading });
  }
  return out;
}

function splitGiantTable(block: ParsedBlock, maxTokens: number): ParsedBlock[] {
  const lines = block.text.split("\n");
  if (lines.length <= 3) return [block];
  const headerLines = lines.slice(0, 2);
  const headerText = headerLines.join("\n");
  const headerTokens = estimateTokens(headerText);
  if (headerTokens >= maxTokens) return [block];

  const rowStartBase = block.startChar + headerText.length + 1;
  const parts: ParsedBlock[] = [];
  let currentRows: string[] = [];
  let currentTokens = headerTokens;
  let currentStart = block.startChar;
  let offset = rowStartBase;

  for (let idx = 2; idx < lines.length; idx += 1) {
    const row = lines[idx]!;
    const rowTokens = estimateTokens(row);
    if (currentRows.length > 0 && currentTokens + rowTokens > maxTokens) {
      parts.push({
        kind: "table",
        text: `${headerText}\n${currentRows.join("\n")}`,
        startChar: currentStart,
      });
      currentRows = [];
      currentTokens = headerTokens;
      currentStart = offset;
    }
    currentRows.push(row);
    currentTokens += rowTokens;
    offset += row.length + 1;
  }
  if (currentRows.length > 0) {
    parts.push({
      kind: "table",
      text: `${headerText}\n${currentRows.join("\n")}`,
      startChar: currentStart,
    });
  }
  return parts;
}

function joinUnits(units: ChunkUnit[]): string {
  let out = "";
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]!;
    if (i === 0) {
      out = unit.text;
    } else {
      out += unit.separator + unit.text;
    }
  }
  return out.trim();
}

function buildOverlapUnits(
  emittedUnits: ChunkUnit[],
  overlapBudget: number,
  maxAllowedTokens: number,
): ChunkUnit[] {
  const budget = Math.min(overlapBudget, maxAllowedTokens);
  if (budget <= 0 || emittedUnits.length === 0) return [];

  // Never copy the entire previous chunk as overlap (ensure forward progress & advancing startChar).
  if (emittedUnits.length === 1) {
    const sole = emittedUnits[0]!;
    if (sole.isAtomic || sole.isHeading) return [];
    const sentences = splitSentencesWithOffsets(sole.text, sole.startChar);
    if (sentences.length <= 1) return [];
    const picked: ChunkUnit[] = [];
    let acc = 0;
    for (let i = sentences.length - 1; i >= 1; i -= 1) {
      const seg = sentences[i]!;
      const tokens = estimateTokens(seg.text);
      if (acc + tokens > budget) break;
      picked.unshift({
        text: seg.text,
        startChar: seg.startChar,
        tokens,
        separator: " ",
        isOverlap: true,
        breadcrumb: sole.breadcrumb,
      });
      acc += tokens;
    }
    return picked;
  }

  const picked: ChunkUnit[] = [];
  let acc = 0;
  for (let i = emittedUnits.length - 1; i >= 1; i -= 1) {
    const unit = emittedUnits[i]!;
    if (unit.isAtomic && unit.tokens > budget) break;
    if (acc + unit.tokens <= budget) {
      picked.unshift({ ...unit, isOverlap: true });
      acc += unit.tokens;
      continue;
    }
    // If no unit has been picked yet and this trailing paragraph is larger than budget, take trailing sentences.
    if (picked.length === 0 && !unit.isAtomic && !unit.isHeading) {
      const sentences = splitSentencesWithOffsets(unit.text, unit.startChar);
      for (let j = sentences.length - 1; j >= 0; j -= 1) {
        const seg = sentences[j]!;
        const tokens = estimateTokens(seg.text);
        if (acc + tokens > budget) break;
        picked.unshift({
          text: seg.text,
          startChar: seg.startChar,
          tokens,
          separator: " ",
          isOverlap: true,
          breadcrumb: unit.breadcrumb,
        });
        acc += tokens;
      }
    }
    break;
  }

  if (picked.length > 0 && picked[0]) {
    picked[0] = { ...picked[0], separator: "\n\n" };
  }
  return picked;
}

export function chunkText(text: string, page: number, config: ChunkConfig): Chunk[] {
  if (!text) return [];
  const { body, bodyStartChar } = stripYamlFrontmatter(text);
  if (!body.trim()) return [];

  const chunkSize = Math.max(1, Math.floor(config.chunkSize || DEFAULT_CHUNK_SIZE));
  const minTokens = Math.max(0, Math.floor(config.minTokens ?? 0));
  const overlapBudget =
    config.chunkOverlap > 0
      ? Math.min(Math.floor(config.chunkOverlap), Math.floor(chunkSize * 0.5))
      : 0;

  const blocks = parseMarkdownBlocks(body, bodyStartChar);
  if (blocks.length === 0) return [];

  const chunks: Chunk[] = [];
  let headerStack: HeaderItem[] = [];
  let activeBreadcrumb = "";
  let currentUnits: ChunkUnit[] = [];
  let currentTokens = 0;

  const emitCurrent = (nextUnitTokens = 0) => {
    if (currentUnits.length === 0) return;
    const nonOverlap = currentUnits.filter((u) => !u.isOverlap);
    if (nonOverlap.length === 0) {
      currentUnits = [];
      currentTokens = 0;
      return;
    }
    const content = joinUnits(currentUnits);
    if (!content) {
      currentUnits = [];
      currentTokens = 0;
      return;
    }
    const breadcrumb = nonOverlap[nonOverlap.length - 1]!.breadcrumb;
    const startChar = currentUnits[0]!.startChar;
    const tokenCount = estimateTokens(content);
    chunks.push({
      index: chunks.length,
      content,
      page,
      startChar,
      tokenCount,
      headerBreadcrumb: breadcrumb,
    });

    const maxOverlapAllowance = Math.max(0, chunkSize - Math.min(nextUnitTokens, chunkSize));
    const overlap = buildOverlapUnits(currentUnits, overlapBudget, maxOverlapAllowance);
    currentUnits = overlap;
    currentTokens = overlap.reduce((sum, u) => sum + u.tokens, 0);
  };

  const hasNonHeadingBody = () => currentUnits.some((u) => !u.isHeading && !u.isOverlap);

  const pushUnit = (unit: ChunkUnit) => {
    if (currentUnits.length > 0 && currentTokens + unit.tokens > chunkSize) {
      // Avoid emitting an orphan heading chunk right before its content block.
      if (hasNonHeadingBody()) {
        emitCurrent(unit.tokens);
        // If overlap + unit still overflows (e.g. unit alone is near chunkSize), drop overlap to avoid immediate bloat.
        if (currentUnits.length > 0 && currentTokens + unit.tokens > chunkSize) {
          currentUnits = [];
          currentTokens = 0;
        }
      } else if (unit.isHeading) {
        // Heading following only headings overflows: emit before starting new heading.
        emitCurrent(unit.tokens);
      }
    }
    currentUnits.push(unit);
    currentTokens += unit.tokens;
  };

  for (const block of blocks) {
    if (block.kind === "heading") {
      const level = block.level ?? 1;
      const headingText = block.headingText ?? block.text;
      const nextStack = headerStack.filter((item) => item.level < level);
      nextStack.push({ level, text: headingText });
      const nextBreadcrumb = nextStack.map((item) => item.text).join(" > ");
      const headingTokens = estimateTokens(block.text);

      // Flush previous section BEFORE updating breadcrumb if adding this heading would overflow.
      if (hasNonHeadingBody() && currentTokens + headingTokens > chunkSize) {
        emitCurrent(headingTokens);
      }

      headerStack = nextStack;
      activeBreadcrumb = nextBreadcrumb;
      pushUnit({
        text: block.text,
        startChar: block.startChar,
        tokens: headingTokens,
        separator: "\n\n",
        isHeading: true,
        breadcrumb: activeBreadcrumb,
      });
      continue;
    }

    if (block.kind === "code") {
      const tokens = estimateTokens(block.text);
      // Protect fenced code block: never split its interior; keep intact in its own chunk if needed.
      if (hasNonHeadingBody() && currentTokens + tokens > chunkSize) {
        emitCurrent(tokens);
      }
      if (currentUnits.length > 0 && currentTokens + tokens > chunkSize && currentUnits.every((u) => u.isOverlap)) {
        currentUnits = [];
        currentTokens = 0;
      }
      currentUnits.push({
        text: block.text,
        startChar: block.startChar,
        tokens,
        separator: "\n\n",
        isAtomic: true,
        breadcrumb: activeBreadcrumb,
      });
      currentTokens += tokens;
      if (currentTokens >= chunkSize) {
        emitCurrent(0);
      }
      continue;
    }

    if (block.kind === "table") {
      const tokens = estimateTokens(block.text);
      const giantTableLimit = Math.max(chunkSize * 3, 2048);
      const tableBlocks = tokens > giantTableLimit ? splitGiantTable(block, chunkSize) : [block];
      for (const tb of tableBlocks) {
        const tbTokens = estimateTokens(tb.text);
        if (hasNonHeadingBody() && currentTokens + tbTokens > chunkSize) {
          emitCurrent(tbTokens);
        }
        if (currentUnits.length > 0 && currentTokens + tbTokens > chunkSize && currentUnits.every((u) => u.isOverlap)) {
          currentUnits = [];
          currentTokens = 0;
        }
        currentUnits.push({
          text: tb.text,
          startChar: tb.startChar,
          tokens: tbTokens,
          separator: "\n\n",
          isAtomic: true,
          breadcrumb: activeBreadcrumb,
        });
        currentTokens += tbTokens;
        if (currentTokens >= chunkSize) {
          emitCurrent(0);
        }
      }
      continue;
    }

    // Regular paragraph
    const paraTokens = estimateTokens(block.text);
    if (paraTokens <= chunkSize) {
      pushUnit({
        text: block.text,
        startChar: block.startChar,
        tokens: paraTokens,
        separator: "\n\n",
        breadcrumb: activeBreadcrumb,
      });
      continue;
    }

    // Oversized paragraph: split by sentences (and hard-slice any single oversized sentence)
    const sentences = splitSentencesWithOffsets(block.text, block.startChar);
    let firstInPara = true;
    for (const sentence of sentences) {
      const pieces = splitOversizedSegment(sentence, chunkSize);
      for (const piece of pieces) {
        const pieceTokens = estimateTokens(piece.text);
        const sep: "\n\n" | " " = firstInPara ? "\n\n" : " ";
        firstInPara = false;
        pushUnit({
          text: piece.text,
          startChar: piece.startChar,
          tokens: pieceTokens,
          separator: sep,
          breadcrumb: activeBreadcrumb,
        });
      }
    }
  }

  // Handle remaining tail: short-page floor (>= 1 chunk) + short-tail merge (< minTokens merges into previous chunk).
  const remainingNew = currentUnits.filter((u) => !u.isOverlap);
  if (remainingNew.length > 0) {
    const newText = joinUnits(remainingNew);
    const newTokens = estimateTokens(newText);
    if (chunks.length > 0 && minTokens > 0 && newTokens < minTokens) {
      const prev = chunks[chunks.length - 1]!;
      prev.content = `${prev.content}\n\n${newText}`.trim();
      prev.tokenCount = estimateTokens(prev.content);
    } else {
      const content = joinUnits(currentUnits);
      if (content) {
        chunks.push({
          index: chunks.length,
          content,
          page,
          startChar: currentUnits[0]!.startChar,
          tokenCount: estimateTokens(content),
          headerBreadcrumb: remainingNew[remainingNew.length - 1]!.breadcrumb,
        });
      }
    }
  }

  return chunks;
}
