import type { ArchiveSourceSummary, ReferenceEntry } from "@/types"

export type InlineMarkdownToken =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; text: string }
  | { type: "em"; text: string }
  | { type: "del"; text: string }
  | { type: "link"; text: string; href: string }

const INLINE_TOKEN_RE =
  /\\([\\`*~\[\]])|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*/g

function pushText(tokens: InlineMarkdownToken[], text: string) {
  if (!text) return
  const last = tokens[tokens.length - 1]
  if (last && last.type === "text") {
    last.text += text
  } else {
    tokens.push({ type: "text", text })
  }
}

/** Parse inline Markdown spans (code, bold, italic, strikethrough, http(s) links)
 * for compact reference labels and annotations without promoting block syntax or
 * turning underscore-delimited identifiers into italics. */
export function parseInlineMarkdown(input: string): InlineMarkdownToken[] {
  if (!input) return []
  const tokens: InlineMarkdownToken[] = []
  let lastIndex = 0

  for (const match of input.matchAll(INLINE_TOKEN_RE)) {
    const start = match.index ?? 0
    if (start > lastIndex) {
      pushText(tokens, input.slice(lastIndex, start))
    }

    if (match[1] !== undefined) {
      pushText(tokens, match[1])
    } else if (match[2] !== undefined) {
      tokens.push({ type: "code", text: match[2] })
    } else if (match[3] !== undefined && match[4] !== undefined) {
      tokens.push({ type: "link", text: match[3], href: match[4] })
    } else if (match[5] !== undefined) {
      tokens.push({ type: "strong", text: match[5] })
    } else if (match[6] !== undefined) {
      tokens.push({ type: "del", text: match[6] })
    } else if (match[7] !== undefined) {
      tokens.push({ type: "em", text: match[7] })
    }

    lastIndex = start + match[0].length
  }

  if (lastIndex < input.length) {
    pushText(tokens, input.slice(lastIndex))
  }
  return tokens
}

function normalizeArchiveCandidate(raw: string): string {
  let s = raw.trim()
  if (s.length >= 2 && s.startsWith("`") && s.endsWith("`")) {
    s = s.slice(1, -1).trim()
  }
  if (s.length >= 2 && s.startsWith("[") && s.endsWith("]")) {
    s = s.slice(1, -1).trim()
  }
  s = s.replace(/^\.\/+/, "").replace(/^\/+/, "")
  s = s.replace(/^(?:archives|raw)\//i, "")
  return s.toLowerCase()
}

function basenameOf(path: string): string {
  const idx = path.lastIndexOf("/")
  return idx >= 0 ? path.slice(idx + 1) : path
}

/** Drop unresolved, unannotated source entries whose raw text is solely a bare
 * filename or path already represented in archiveSources. Entries with
 * annotations or additional context stay visible. */
export function filterRedundantSourceEntries(
  sources: ReferenceEntry[],
  archiveSources: ArchiveSourceSummary[],
): ReferenceEntry[] {
  if (sources.length === 0 || archiveSources.length === 0) return sources

  const fullPaths = new Set<string>()
  const basenameCounts = new Map<string, number>()

  for (const src of archiveSources) {
    const rel = src.relative_path.trim().replace(/^\/+/, "").toLowerCase()
    if (!rel) continue
    fullPaths.add(rel)
    const base = basenameOf(rel)
    basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1)
  }

  const uniqueBasenames = new Set<string>()
  for (const [base, count] of basenameCounts) {
    if (count === 1) uniqueBasenames.add(base)
  }

  return sources.filter((entry) => {
    if (entry.target_document_id || entry.annotation.trim() !== "") return true
    const candidate = normalizeArchiveCandidate(entry.raw_text)
    if (!candidate) return true
    return !fullPaths.has(candidate) && !uniqueBasenames.has(candidate)
  })
}
