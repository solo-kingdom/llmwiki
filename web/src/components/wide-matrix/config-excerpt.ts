import type { WideMatrixLinkage, WideMatrixPool } from "@/types"

export interface ConfigExcerptResult {
  summary: string
  matchCount: number
  totalCount: number
  excerpt: string
}

export type CellSegment =
  | { kind: "text"; text: string }
  | { kind: "pool"; poolId: string }

const POOL_TOKEN_RE = /\{\{pool:([a-zA-Z0-9_.-]+)\}\}/g

export function parsePoolTokens(text: string): CellSegment[] {
  const out: CellSegment[] = []
  let last = 0
  for (const m of text.matchAll(POOL_TOKEN_RE)) {
    const idx = m.index ?? 0
    if (idx > last) {
      out.push({ kind: "text", text: text.slice(last, idx) })
    }
    out.push({ kind: "pool", poolId: m[1]! })
    last = idx + m[0].length
  }
  if (last < text.length) {
    out.push({ kind: "text", text: text.slice(last) })
  }
  return out
}

export function cleanPoolTokens(text: string, pools?: Record<string, WideMatrixPool>): string {
  return text.replace(POOL_TOKEN_RE, (_, poolId: string) => pools?.[poolId]?.label ?? poolId)
}

export function formatConfigContent(raw: string, format?: string): string {
  const trimmed = (raw ?? "").trim()
  if (!trimmed) return ""
  const looksJson =
    format === "json" ||
    ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]")))
  if (looksJson) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2)
    } catch {
      return raw
    }
  }
  return raw
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function tokenMatchesText(haystack: string, token: string): boolean {
  const clean = token.trim()
  if (!clean) return false
  if (/^-?\d+$/.test(clean)) {
    const re = new RegExp(`(?:^|[^\\w-])${escapeRegExp(clean)}(?=$|[^\\w-])`)
    return re.test(haystack)
  }
  return haystack.toLowerCase().includes(clean.toLowerCase())
}

function truncateExcerpt(text: string, maxChars = 6400): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n...（命中片段已截断前 ${maxChars} 字符，完整内容见下方原文）`
}

/**
 * Domain-agnostic config snippet extractor for Wide Matrix conversion modals.
 * Supports JSON arrays, JSON objects, and line-based text/TSV/YAML configs.
 */
export function extractMatrixConfigExcerpt(
  raw: string,
  format: string | undefined,
  matchers: string[] | undefined,
): ConfigExcerptResult | null {
  const tokens = (matchers ?? []).map((t) => t.trim()).filter(Boolean)
  const trimmed = (raw ?? "").trim()
  if (!trimmed || tokens.length === 0) return null

  const looksJson =
    format === "json" ||
    ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]")))

  if (looksJson) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        const matched = parsed.filter((item) => {
          const serialized = JSON.stringify(item)
          return tokens.some((tok) => tokenMatchesText(serialized, tok))
        })
        if (matched.length === 0) return null
        return {
          summary: `命中 ${matched.length} / ${parsed.length} 条记录（关键词：${tokens.slice(0, 6).join(", ")}${tokens.length > 6 ? "…" : ""}）`,
          matchCount: matched.length,
          totalCount: parsed.length,
          excerpt: truncateExcerpt(JSON.stringify(matched, null, 2)),
        }
      }
      if (parsed && typeof parsed === "object") {
        const rec = parsed as Record<string, unknown>
        const keys = Object.keys(rec)
        const directMatched: Record<string, unknown> = {}
        const valueMatched: Record<string, unknown> = {}
        for (const k of keys) {
          if (tokens.some((tok) => k.toLowerCase() === tok.toLowerCase() || tokenMatchesText(k, tok))) {
            directMatched[k] = rec[k]
          } else {
            const val = rec[k]
            if (Array.isArray(val)) {
              const sub = val.filter((el) => {
                const s = JSON.stringify(el)
                return tokens.some((tok) => tokenMatchesText(s, tok))
              })
              if (sub.length > 0) valueMatched[k] = sub
            } else {
              const s = JSON.stringify(val)
              if (tokens.some((tok) => tokenMatchesText(s, tok))) {
                valueMatched[k] = val
              }
            }
          }
        }
        const picked = Object.keys(directMatched).length > 0 ? directMatched : valueMatched
        const pickedKeys = Object.keys(picked)
        if (pickedKeys.length === 0) return null
        return {
          summary: `命中 ${pickedKeys.length} / ${keys.length} 个配置键（${pickedKeys.slice(0, 5).join(", ")}${pickedKeys.length > 5 ? "…" : ""}）`,
          matchCount: pickedKeys.length,
          totalCount: keys.length,
          excerpt: truncateExcerpt(JSON.stringify(picked, null, 2)),
        }
      }
    } catch {
      // Fall through to line-based extraction
    }
  }

  // Plain text / TSV / YAML line-based extraction
  const lines = raw.split(/\r?\n/)
  const out: string[] = []
  let activeHeader: string | null = null
  let headerEmitted = false
  let matchedLineCount = 0

  for (const ln of lines) {
    const t = ln.trim()
    if (!t) continue
    if (t.startsWith("#")) {
      activeHeader = ln
      headerEmitted = false
      continue
    }
    if (tokens.some((tok) => tokenMatchesText(ln, tok))) {
      if (activeHeader && !headerEmitted) {
        out.push(activeHeader)
        headerEmitted = true
      }
      out.push(ln)
      matchedLineCount += 1
    }
  }
  if (matchedLineCount === 0) return null
  const preview =
    out.slice(0, 45).join("\n") +
    (out.length > 45 ? `\n...（共命中 ${matchedLineCount} 行，点击下方展开全部 ${lines.length} 行原文）` : "")
  return {
    summary: `命中 ${matchedLineCount} / ${lines.length} 行（关键词：${tokens.slice(0, 6).join(", ")}${tokens.length > 6 ? "…" : ""}）`,
    matchCount: matchedLineCount,
    totalCount: lines.length,
    excerpt: preview,
  }
}

export type LinkageRole = "focus" | "primary" | "companion" | "global_req"

export interface LinkageHighlightState {
  roles: Map<string, LinkageRole>
  hitConfigKeys: Set<string>
}

/**
 * Bidirectional cross-column linkage propagation for the compact matrix tab.
 * Follows "primary" edges transitively upstream and downstream from the focused
 * item, while surfacing adjacent "companion" / "global_req" edges as dashed
 * without cascading through them into unrelated branches.
 */
export function computeLinkageHighlight(
  linkage: WideMatrixLinkage,
  focusItemId: string,
): LinkageHighlightState {
  const roles = new Map<string, LinkageRole>()
  const hitConfigKeys = new Set<string>()
  const itemToCol = new Map<string, number>()
  const itemMeta = new Map<string, { configKeys?: string[] }>()

  linkage.columns.forEach((col, cIdx) => {
    for (const it of col.items) {
      itemToCol.set(it.id, cIdx)
      itemMeta.set(it.id, it)
    }
  })
  if (!itemToCol.has(focusItemId)) return { roles, hitConfigKeys }

  const outPrimary = new Map<string, string[]>()
  const inPrimary = new Map<string, string[]>()
  const adjSide = new Map<string, Array<{ id: string; role: "companion" | "global_req" }>>()

  for (const edge of linkage.links ?? []) {
    const role = edge.role ?? "primary"
    if (role === "primary") {
      const o = outPrimary.get(edge.from) ?? []
      o.push(edge.to)
      outPrimary.set(edge.from, o)
      const i = inPrimary.get(edge.to) ?? []
      i.push(edge.from)
      inPrimary.set(edge.to, i)
    } else {
      const a = adjSide.get(edge.from) ?? []
      a.push({ id: edge.to, role })
      adjSide.set(edge.from, a)
      const b = adjSide.get(edge.to) ?? []
      b.push({ id: edge.from, role })
      adjSide.set(edge.to, b)
    }
  }

  roles.set(focusItemId, "focus")
  const primarySet = new Set<string>([focusItemId])

  // Traverse downstream along primary edges
  const downQueue = [focusItemId]
  const seenDown = new Set<string>([focusItemId])
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!
    for (const nxt of outPrimary.get(cur) ?? []) {
      if (!seenDown.has(nxt)) {
        seenDown.add(nxt)
        primarySet.add(nxt)
        if (!roles.has(nxt)) roles.set(nxt, "primary")
        downQueue.push(nxt)
      }
    }
  }

  // Traverse upstream along primary edges
  const upQueue = [focusItemId]
  const seenUp = new Set<string>([focusItemId])
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!
    for (const prev of inPrimary.get(cur) ?? []) {
      if (!seenUp.has(prev)) {
        seenUp.add(prev)
        primarySet.add(prev)
        if (!roles.has(prev)) roles.set(prev, "primary")
        upQueue.push(prev)
      }
    }
  }

  // Attach 1-hop companion / global_req items without cascading further
  for (const pid of primarySet) {
    for (const side of adjSide.get(pid) ?? []) {
      if (!roles.has(side.id)) {
        roles.set(side.id, side.role)
      }
    }
  }

  // Collect hit configs from hit columns & items
  const hitColIndices = new Set<number>()
  for (const id of roles.keys()) {
    const cIdx = itemToCol.get(id)
    if (cIdx !== undefined) hitColIndices.add(cIdx)
    for (const ck of itemMeta.get(id)?.configKeys ?? []) {
      hitConfigKeys.add(ck)
    }
  }
  for (const cIdx of hitColIndices) {
    for (const ck of linkage.columns[cIdx]?.configKeys ?? []) {
      hitConfigKeys.add(ck)
    }
  }

  return { roles, hitConfigKeys }
}

export function excelColLetter(index: number): string {
  let n = index + 1
  let out = ""
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}
