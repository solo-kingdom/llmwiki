import type { MirrorCategory, MirrorSearchHit } from "@/types"

export interface HighlightSegment {
  text: string
  match: boolean
}

const TOKEN_SPLIT_RE = /[\s,，。、;；:：/\\|()（）[\]【】"'！？?!]+/
const CJK_RUN_RE = /[\u4e00-\u9fff\u3400-\u4dbf]+/g
const ASCII_OR_CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]+|[A-Za-z0-9_+.#-]+/g

/** Strip YAML frontmatter block if present at the top of markdown content. */
export function stripFrontmatterText(raw: string): string {
  const cleaned = raw.replace(/^\uFEFF/, "")
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(cleaned)
  return match ? cleaned.slice(match[0].length) : cleaned
}

/** Clean markdown syntax into readable plain text for search result snippets. */
export function cleanMarkdownForSnippet(raw: string): string {
  return stripFrontmatterText(raw)
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, " "))
    .replace(/\[\[([^\]|#]+?)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, target: string, label?: string) =>
      (label ?? target).trim(),
    )
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*~]+/g, "")
    .replace(/(^|\s)_+|_+(\s|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim()
}

/** Extract primary search tokens (preserving CJK / ASCII words and full phrase). */
export function extractSearchTerms(query: string): string[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  const terms = new Set<string>([trimmed])
  for (const piece of trimmed.split(TOKEN_SPLIT_RE)) {
    const clean = piece.trim()
    if (!clean) continue
    terms.add(clean)
    const subMatches = clean.match(ASCII_OR_CJK_RE)
    if (subMatches && subMatches.length > 1) {
      for (const sub of subMatches) {
        if (sub.length >= 2 || /[\u4e00-\u9fff]/.test(sub)) {
          terms.add(sub)
        }
      }
    }
  }
  return [...terms].sort((a, b) => b.length - a.length)
}

/** Generate overlapping 2-gram chunks for CJK runs (length >= 3) as fallback highlight terms. */
export function extractChineseBigrams(query: string): string[] {
  const out = new Set<string>()
  for (const match of query.matchAll(CJK_RUN_RE)) {
    const run = match[0]
    if (run.length < 2) continue
    if (run.length === 2) {
      out.add(run)
      continue
    }
    for (let i = 0; i <= run.length - 2; i += 1) {
      out.add(run.slice(i, i + 2))
    }
  }
  return [...out]
}

/** Resolve the effective highlight terms against a specific text (with CJK 2-gram fallback). */
export function resolveHighlightTerms(text: string, query: string): string[] {
  const primary = extractSearchTerms(query)
  if (primary.length === 0 || !text) return []
  const lowerText = text.toLowerCase()
  const matched = new Set<string>()

  for (const term of primary) {
    if (lowerText.includes(term.toLowerCase())) {
      matched.add(term)
    }
  }

  // Fallback: for any CJK run (len >= 3) that did not appear verbatim in text, add matching 2-grams.
  for (const match of query.matchAll(CJK_RUN_RE)) {
    const run = match[0]
    if (run.length >= 3 && !lowerText.includes(run)) {
      for (let i = 0; i <= run.length - 2; i += 1) {
        const gram = run.slice(i, i + 2)
        if (lowerText.includes(gram)) {
          matched.add(gram)
        }
      }
    }
  }

  return [...matched].sort((a, b) => b.length - a.length)
}

/** Build a centered snippet around the first query match, or the leading summary. */
export function buildContentSnippet(raw: string, query: string, maxLen = 180): string {
  const cleaned = cleanMarkdownForSnippet(raw)
  if (!cleaned) return ""
  const q = query.trim()
  if (!q) {
    return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen).trimEnd()}…`
  }

  const lower = cleaned.toLowerCase()
  const lowerQ = q.toLowerCase()
  let idx = lower.indexOf(lowerQ)
  if (idx < 0) {
    for (const term of extractSearchTerms(q)) {
      const found = lower.indexOf(term.toLowerCase())
      if (found >= 0 && (idx < 0 || found < idx)) idx = found
    }
  }
  if (idx < 0) {
    for (const gram of extractChineseBigrams(q)) {
      const found = lower.indexOf(gram)
      if (found >= 0 && (idx < 0 || found < idx)) idx = found
    }
  }
  if (idx < 0) {
    return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen).trimEnd()}…`
  }

  const before = Math.min(56, Math.floor(maxLen / 3))
  let start = Math.max(0, idx - before)
  if (start > 0) {
    const space = cleaned.indexOf(" ", start)
    if (space > start && space < idx && idx - space <= before) {
      start = space + 1
    }
  }
  const end = Math.min(cleaned.length, start + maxLen)
  const slice = cleaned.slice(start, end).trim()
  return `${start > 0 ? "…" : ""}${slice}${end < cleaned.length ? "…" : ""}`
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Split text into matched/unmatched segments for safe React highlighting. */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const trimmed = query.trim()
  if (!text || !trimmed) return text ? [{ text, match: false }] : []

  const effectiveTerms = resolveHighlightTerms(text, trimmed)
  if (effectiveTerms.length === 0) return [{ text, match: false }]

  const regex = new RegExp(`(${effectiveTerms.map(escapeRegExp).join("|")})`, "gi")
  const parts = text.split(regex)
  const lowerTerms = new Set(effectiveTerms.map((t) => t.toLowerCase()))
  const out: HighlightSegment[] = []
  for (const part of parts) {
    if (!part) continue
    const isMatch = lowerTerms.has(part.toLowerCase())
    const prev = out[out.length - 1]
    if (prev && prev.match === isMatch) {
      prev.text += part
    } else {
      out.push({ text: part, match: isMatch })
    }
  }
  return out
}

/** Shared heading slugifier matching Wiki Reader heading DOM ids. */
export function headingSlugify(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")
}

/** Extract the deepest heading slug from a chunk's `header_breadcrumb` (e.g. "A > B > C"). */
export function extractLastHeadingSlug(breadcrumb: string | undefined): string {
  if (!breadcrumb) return ""
  const parts = breadcrumb
    .split(/\s*>\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) return ""
  return headingSlugify(parts[parts.length - 1] ?? "")
}

export type MirrorCategoryFilter = "all" | MirrorCategory

/** Toggle a Mirror category filter chip; clicking the active category resets to "all". */
export function nextMirrorCategoryFilter(
  current: MirrorCategoryFilter,
  target: MirrorCategoryFilter,
): MirrorCategoryFilter {
  if (target === "all") return "all"
  return current === target ? "all" : target
}

/** Build the compact subtitle path line (folder_path / slug) for a Mirror search hit. */
export function formatMirrorHitPath(hit: Pick<MirrorSearchHit, "folder_path" | "slug">): string {
  const folder = hit.folder_path.replace(/^\/+|\/+$/g, "")
  return folder ? `${folder} / ${hit.slug}` : hit.slug
}

/** Pick the best readable snippet for a Mirror search hit. */
export function resolveMirrorHitSnippet(
  hit: Pick<MirrorSearchHit, "snippet" | "subtitle" | "plain">,
  query: string,
): string {
  if (hit.snippet.trim()) return buildContentSnippet(hit.snippet.trim(), query, 220)
  const fallback = hit.subtitle.trim() || hit.plain.trim()
  return fallback ? buildContentSnippet(fallback, query, 180) : ""
}
