import { headingSlugify } from "@/lib/search-snippet"
import { withSpaceQuery } from "@/lib/space-route"

export interface WikiLinkIndexItem {
  id: string
  filename: string
  title?: string
  path?: string
  relative_path?: string
  aliases?: string[]
}

export interface BlueprintLinkIndexItem {
  id: string
  category: string
  slug: string
  title?: string
}

const BLUEPRINT_TARGET_RE = /^(?:blueprint|mirror):(.+)$/i

/** Parse `blueprint:<category>/<slug>` or `mirror:<category>/<slug>` targets. */
export function parseBlueprintLinkTarget(
  rawTarget: string,
): { category: string; slug: string } | null {
  const m = BLUEPRINT_TARGET_RE.exec(rawTarget.trim())
  if (!m) return null
  const body = (m[1] ?? "").split("#")[0]?.trim().replace(/^\/+|\/+$/g, "") ?? ""
  const slash = body.indexOf("/")
  if (slash <= 0) return null
  const category = body.slice(0, slash).trim().toLowerCase()
  const slug = body.slice(slash + 1).trim().replace(/^\/+|\/+$/g, "").toLowerCase()
  if (!category || !slug) return null
  return { category, slug }
}

/** Build a lookup map keyed by `<category>/<slug>` for resolving [[blueprint:...]] links. */
export function buildBlueprintLinkIndex(
  items: readonly BlueprintLinkIndexItem[],
): Map<string, BlueprintLinkIndexItem> {
  const index = new Map<string, BlueprintLinkIndexItem>()
  for (const item of items) {
    const cat = item.category.trim().toLowerCase()
    const slug = item.slug.trim().toLowerCase()
    if (!cat || !slug || !item.id) continue
    index.set(`${cat}/${slug}`, { ...item, category: cat, slug })
  }
  return index
}

/** Resolve a raw `blueprint:<cat>/<slug>` target against the blueprint index. */
export function resolveBlueprintLinkTarget(
  rawTarget: string,
  blueprintIndex?: ReadonlyMap<string, BlueprintLinkIndexItem>,
): BlueprintLinkIndexItem | null {
  if (!blueprintIndex) return null
  const parsed = parseBlueprintLinkTarget(rawTarget)
  if (!parsed) return null
  return blueprintIndex.get(`${parsed.category}/${parsed.slug}`) ?? null
}

/** Build an internal `/mirror/item/:id` URL (with optional `?space=`). */
export function buildMirrorItemTargetUrl(itemId: string, spaceId?: string): string {
  const base = `/mirror/item/${encodeURIComponent(itemId)}`
  return spaceId ? withSpaceQuery(base, spaceId) : base
}

/** Match backend src/engine/references.ts slugify (spaces -> hyphens). */
export function refSlugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/ /g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
}

function stripMdExt(value: string): string {
  return value.replace(/\.md$/i, "")
}

function setIfAbsent(map: Map<string, string>, key: string, docId: string): void {
  const clean = key.trim().toLowerCase()
  if (clean && !map.has(clean)) {
    map.set(clean, docId)
  }
}

/**
 * Build a multi-key lookup index aligned with backend ReferenceParser:
 * indexes relative_path, path-without-wiki-prefix, filename, title, aliases, and slugified variants.
 */
export function buildWikiLinkIndex(documents: readonly WikiLinkIndexItem[]): Map<string, string> {
  const index = new Map<string, string>()

  // Pass 1: exact paths take highest precedence
  for (const item of documents) {
    const rawRel = (item.relative_path || `${item.path ?? ""}/${item.filename}`)
      .replace(/\/+/g, "/")
      .replace(/^\/+/, "")
    if (rawRel) {
      const noExt = stripMdExt(rawRel)
      index.set(rawRel.toLowerCase(), item.id)
      index.set(noExt.toLowerCase(), item.id)
      const stripped = noExt.replace(/^wiki\//i, "")
      if (stripped) {
        index.set(stripped.toLowerCase(), item.id)
        index.set(`${stripped.toLowerCase()}.md`, item.id)
        setIfAbsent(index, refSlugify(stripped), item.id)
      }
    }
  }

  // Pass 2: filename, title, aliases, and slug variants
  for (const item of documents) {
    const filenameLower = item.filename.trim().toLowerCase()
    const baseNoExt = stripMdExt(filenameLower)
    setIfAbsent(index, filenameLower, item.id)
    setIfAbsent(index, baseNoExt, item.id)
    setIfAbsent(index, baseNoExt.replace(/_/g, " "), item.id)
    setIfAbsent(index, refSlugify(baseNoExt), item.id)
    setIfAbsent(index, headingSlugify(baseNoExt), item.id)

    if (item.title) {
      const titleLower = item.title.trim().toLowerCase()
      setIfAbsent(index, titleLower, item.id)
      setIfAbsent(index, refSlugify(titleLower), item.id)
      setIfAbsent(index, headingSlugify(titleLower), item.id)
    }

    for (const alias of item.aliases ?? []) {
      const cleanAlias = alias.trim().toLowerCase()
      if (!cleanAlias) continue
      setIfAbsent(index, cleanAlias, item.id)
      setIfAbsent(index, refSlugify(cleanAlias), item.id)
      setIfAbsent(index, headingSlugify(cleanAlias), item.id)
    }
  }

  return index
}

export interface ResolvedWikiLink {
  docId: string
  sectionSlug: string
}

/** Resolve a raw wiki target (supporting `Page#Section`, relative paths, titles, aliases, slugs). */
export function resolveWikiLinkTarget(
  rawTarget: string,
  linkIndex: ReadonlyMap<string, string>,
): ResolvedWikiLink | null {
  let decoded = rawTarget.trim()
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // keep raw target when percent-encoding is partial
  }
  const hashIndex = decoded.indexOf("#")
  const pagePart = (hashIndex >= 0 ? decoded.slice(0, hashIndex) : decoded).trim()
  const sectionRaw = (hashIndex >= 0 ? decoded.slice(hashIndex + 1) : "").trim()
  const sectionSlug = sectionRaw ? headingSlugify(sectionRaw) : ""

  if (!pagePart) return null

  const clean = stripMdExt(pagePart.replace(/^\/+/, "").replace(/^wiki\//i, "")).toLowerCase()
  const baseName = clean.includes("/") ? (clean.split("/").pop() ?? clean) : clean
  const candidates = [
    clean,
    clean.replace(/ /g, "_"),
    clean.replace(/_/g, " "),
    refSlugify(clean),
    headingSlugify(clean),
    baseName,
    baseName.replace(/ /g, "_"),
    baseName.replace(/_/g, " "),
    refSlugify(baseName),
    headingSlugify(baseName),
  ]

  for (const key of candidates) {
    if (!key) continue
    const found = linkIndex.get(key)
    if (found) {
      return { docId: found, sectionSlug }
    }
  }
  return null
}

/** Build an internal `/wiki/:id` URL (with optional `?section=` + `#section` and `?space=`). */
export function buildWikiTargetUrl(
  docId: string,
  opts?: { sectionSlug?: string; spaceId?: string },
): string {
  const base = `/wiki/${encodeURIComponent(docId)}`
  const params = new URLSearchParams()
  if (opts?.sectionSlug) params.set("section", opts.sectionSlug)
  const qs = params.toString()
  let url = qs ? `${base}?${qs}` : base
  if (opts?.spaceId) {
    url = withSpaceQuery(url, opts.spaceId)
  }
  if (opts?.sectionSlug) {
    url += `#${encodeURIComponent(opts.sectionSlug)}`
  }
  return url
}

/** Strip YAML frontmatter block if present at the top of markdown content. */
export function stripFrontmatter(content: string): string {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)
  return match ? content.slice(match[0].length) : content
}

/** Drop a leading h1 that only repeats the page title already shown in the page header. */
export function stripDuplicateTitle(body: string, title: string): string {
  const lines = body.split("\n")
  const index = lines.findIndex((line) => line.trim() !== "")
  const match = index < 0 ? null : /^#\s+(.+?)\s*$/.exec(lines[index] ?? "")
  if (match === null) return body
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\.md$/i, "").replace(/\s+/g, " ")
  if (normalize(match[1] ?? "") !== normalize(title)) return body
  return [...lines.slice(0, index), ...lines.slice(index + 1)].join("\n")
}

/** The page header owns the only h1; demote body headings outside fenced code blocks. */
export function demoteHeadings(content: string): string {
  let fence = ""
  return content
    .split("\n")
    .map((line) => {
      const marker = /^\s*(```+|~~~+)/.exec(line)
      if (marker !== null) {
        const token = marker[1] ?? ""
        if (fence === "") fence = token[0] ?? "`"
        else if (token[0] === fence) fence = ""
        return line
      }
      if (fence !== "") return line
      return line.replace(/^(#{1,5})(\s+)/, (_, hashes: string, space: string) => `${hashes}#${space}`)
    })
    .join("\n")
}

const WIKILINK_RE = /\[\[([^\]|]+?)(?:\\?\|([^\]]*))?\]\]/g

function replaceWikilinksInPlainSegment(
  segment: string,
  linkIndex?: ReadonlyMap<string, string>,
  spaceId?: string,
  blueprintIndex?: ReadonlyMap<string, BlueprintLinkIndexItem>,
): string {
  return segment.replace(WIKILINK_RE, (_match, rawTarget: string, rawLabel?: string) => {
    const cleanTarget = rawTarget.trim()
    if (!cleanTarget) return _match

    // Cross-domain [[blueprint:<category>/<slug>]] / [[mirror:<category>/<slug>]] links
    const bpParsed = parseBlueprintLinkTarget(cleanTarget)
    if (bpParsed) {
      const bpItem = blueprintIndex?.get(`${bpParsed.category}/${bpParsed.slug}`)
      const bpLabel = (rawLabel ?? "").trim() || bpItem?.title || `${bpParsed.category}/${bpParsed.slug}`
      if (bpItem) {
        return `[${bpLabel}](${buildMirrorItemTargetUrl(bpItem.id, spaceId)})`
      }
      return `[${bpLabel}](blueprint:${bpParsed.category}/${bpParsed.slug})`
    }

    const hashIdx = cleanTarget.indexOf("#")
    const pagePart = (hashIdx >= 0 ? cleanTarget.slice(0, hashIdx) : cleanTarget).trim()
    const sectionPart = (hashIdx >= 0 ? cleanTarget.slice(hashIdx + 1) : "").trim()
    const displayLabel = (rawLabel ?? "").trim() || (pagePart ? cleanTarget : sectionPart || cleanTarget)

    // Same-page section anchor: [[#Section]] or [[#Section|Alias]]
    if (!pagePart && sectionPart) {
      const slug = headingSlugify(sectionPart)
      return `[${displayLabel}](#${encodeURIComponent(slug)})`
    }

    if (linkIndex) {
      const resolved = resolveWikiLinkTarget(cleanTarget, linkIndex)
      if (resolved) {
        const href = buildWikiTargetUrl(resolved.docId, {
          ...(resolved.sectionSlug ? { sectionSlug: resolved.sectionSlug } : {}),
          ...(spaceId ? { spaceId } : {}),
        })
        return `[${displayLabel}](${href})`
      }
    }

    const encodedHref = cleanTarget.replace(/ /g, "%20")
    return `[${displayLabel}](${encodedHref})`
  })
}

/**
 * Convert `[[target]]`, `[[target|label]]`, `[[target#section]]`, `[[blueprint:<cat>/<slug>]]`,
 * and `[[mirror:<cat>/<slug>]]` into Markdown links while leaving fenced code blocks and inline code untouched.
 */
export function linkifyWikilinks(
  content: string,
  linkIndex?: ReadonlyMap<string, string>,
  spaceId?: string,
  blueprintIndex?: ReadonlyMap<string, BlueprintLinkIndexItem>,
): string {
  let fence = ""
  return content
    .split("\n")
    .map((line) => {
      const marker = /^\s*(```+|~~~+)/.exec(line)
      if (marker !== null) {
        const token = marker[1] ?? ""
        if (fence === "") fence = token[0] ?? "`"
        else if (token[0] === fence) fence = ""
        return line
      }
      if (fence !== "") return line

      // Split line by inline code spans so `[[literal]]` stays verbatim.
      const parts = line.split(/(`+[^`]*`+)/g)
      return parts
        .map((part, idx) =>
          idx % 2 === 1 ? part : replaceWikilinksInPlainSegment(part, linkIndex, spaceId, blueprintIndex),
        )
        .join("")
    })
    .join("\n")
}

/** Full reader markdown pipeline shared by Wiki Reader and Wiki Editor preview. */
export function prepareWikiMarkdown(
  content: string,
  title: string,
  linkIndex?: ReadonlyMap<string, string>,
  spaceId?: string,
  blueprintIndex?: ReadonlyMap<string, BlueprintLinkIndexItem>,
): string {
  const rawBody = stripFrontmatter(content)
  const body = stripDuplicateTitle(rawBody, title)
  return linkifyWikilinks(demoteHeadings(body), linkIndex, spaceId, blueprintIndex)
}

/** Resolve a backlink / forward / timeline reference summary to a document id. */
export function resolveRefToDocId(
  ref: {
    document_id?: string | undefined
    relative_path?: string | undefined
    path?: string | undefined
    filename?: string | undefined
    title?: string | undefined
  },
  linkIndex: ReadonlyMap<string, string>,
): string | null {
  if (ref.document_id?.trim()) return ref.document_id.trim()
  const candidates: string[] = []
  if (ref.relative_path) candidates.push(ref.relative_path)
  if (ref.path && ref.filename) candidates.push(`${ref.path.replace(/\/+$/, "")}/${ref.filename}`)
  if (ref.path) candidates.push(ref.path)
  if (ref.filename) candidates.push(ref.filename)
  if (ref.title) candidates.push(ref.title)
  for (const candidate of candidates) {
    const resolved = resolveWikiLinkTarget(candidate, linkIndex)
    if (resolved) return resolved.docId
  }
  return null
}

/** Detect an active `[[query` wikilink trigger before the textarea caret. */
export function detectWikilinkTrigger(
  text: string,
  cursor: number,
): { start: number; query: string } | null {
  const before = text.slice(0, cursor)
  const openIdx = before.lastIndexOf("[[")
  if (openIdx < 0) return null
  const fragment = before.slice(openIdx + 2)
  if (fragment.includes("]]") || fragment.includes("\n") || fragment.includes("\r")) {
    return null
  }
  return { start: openIdx, query: fragment }
}

/** Parse comma/Chinese-comma/newline separated tag or alias lists cleanly. */
export function parseCommaList(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const piece of raw.split(/[,，\n]+/)) {
    const clean = piece.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}
