import type {
  ArchiveSearchHit,
  ArchiveSearchMatchType,
  MirrorCategory,
  MirrorItemStatus,
  MirrorSearchHit,
  SearchChunk,
  SearchMatchMode,
  SearchMode,
  SearchResponse,
  SearchScope,
  SpaceSummary,
} from "@/types"
import {
  buildContentSnippet,
  extractLastHeadingSlug,
  formatMirrorHitPath,
  resolveMirrorHitSnippet,
} from "@/lib/search-snippet"

export const RECENT_SEARCHES_KEY = "llmwiki:recent-searches"
const MAX_RECENT_SEARCHES = 6

export type GlobalSearchPresetMode = "hybrid" | "keyword" | "semantic" | "phrase"
export type GlobalSearchSpaceScope = "current" | "mounts" | "all"

export const ARCHIVE_MATCH_LABELS: Record<ArchiveSearchMatchType, string> = {
  both: "名称与正文",
  filename: "文件名",
  title: "标题",
  path: "路径",
  content: "正文命中",
}

export const WIKI_TYPE_LABELS: Record<string, string> = {
  concept: "概念",
  entity: "实体",
  experience: "经验",
  ledger: "台账",
  synthesis: "综合",
  comparison: "对比",
  query: "问题",
  page: "普通页面",
  system: "系统",
}

export interface NormalizedSearchHit {
  key: string
  domain: "wiki" | "archives" | "mirror"
  id: string
  title: string
  path: string
  spaceId: string
  spaceName?: string
  snippet: string
  matchType: string
  updatedAt?: string
  filename?: string
  pageType?: string
  archivedAt?: string
  headerBreadcrumb?: string
  sectionSlug?: string
  archiveKind?: string
  archiveSize?: number
  mirrorCategory?: MirrorCategory
  mirrorStatus?: MirrorItemStatus
}

export function isImeComposingEvent(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return Boolean(event.isComposing || event.keyCode === 229)
}

export function resolveApiSearchModeAndMatch(preset: GlobalSearchPresetMode): {
  mode: SearchMode
  match: SearchMatchMode
} {
  if (preset === "phrase") {
    return { mode: "keyword", match: "phrase" }
  }
  return { mode: preset, match: "fuzzy" }
}

export function resolveSearchSpaceOptions(
  spaceScope: GlobalSearchSpaceScope,
  activeSpace: SpaceSummary | undefined,
  visibleSpaces: SpaceSummary[],
): { include_mounts: boolean; spaces?: string[] } {
  if (spaceScope === "all" && visibleSpaces.length > 1) {
    return {
      include_mounts: false,
      spaces: visibleSpaces.map((s) => s.id),
    }
  }
  if (spaceScope === "mounts" && (activeSpace?.mounted_space_ids?.length ?? 0) > 0) {
    return { include_mounts: true }
  }
  return { include_mounts: false }
}

export function matchTypeBadgeLabel(domain: NormalizedSearchHit["domain"], matchType: string): string {
  if (domain === "archives") {
    return ARCHIVE_MATCH_LABELS[matchType as ArchiveSearchMatchType] ?? matchType
  }
  if (matchType === "hybrid") return "混合"
  if (matchType === "semantic") return "语义"
  if (matchType === "keyword") return "关键词"
  return matchType
}

function fromWikiChunk(hit: SearchChunk, query: string, fallbackSpaceId: string): NormalizedSearchHit {
  const spaceId = hit.space_id || fallbackSpaceId
  const pathLabel = (hit.relative_path || hit.path || "").replace(/^\/+/, "")
  const snippet = hit.snippet?.trim()
    ? buildContentSnippet(hit.snippet, query, 180)
    : buildContentSnippet(hit.content, query, 180)
  return {
    key: `wiki:${spaceId}:${hit.document_id}`,
    domain: "wiki",
    id: hit.document_id,
    title: hit.title || hit.filename,
    path: pathLabel,
    spaceId,
    ...(hit.space_name ? { spaceName: hit.space_name } : {}),
    snippet,
    matchType: hit.match_type ?? "keyword",
    ...(hit.updated_at ? { updatedAt: hit.updated_at } : {}),
    filename: hit.filename,
    ...(hit.page_type ? { pageType: hit.page_type } : {}),
    ...(hit.archived_at ? { archivedAt: hit.archived_at } : {}),
    ...(hit.header_breadcrumb ? { headerBreadcrumb: hit.header_breadcrumb } : {}),
    sectionSlug: extractLastHeadingSlug(hit.header_breadcrumb),
  }
}

function fromArchiveHit(hit: ArchiveSearchHit, query: string, fallbackSpaceId: string): NormalizedSearchHit {
  const spaceId = hit.space_id || fallbackSpaceId
  const snippet = hit.snippet?.trim() ? buildContentSnippet(hit.snippet, query, 180) : ""
  return {
    key: `archives:${spaceId}:${hit.file.id}`,
    domain: "archives",
    id: hit.file.id,
    title: hit.file.title || hit.file.filename,
    path: hit.file.relative_path,
    spaceId,
    ...(hit.space_name ? { spaceName: hit.space_name } : {}),
    snippet,
    matchType: hit.match_type,
    ...(hit.file.updated_at ? { updatedAt: hit.file.updated_at } : {}),
    filename: hit.file.filename,
    archiveKind: hit.file.kind,
    archiveSize: hit.file.size,
  }
}

function fromMirrorHit(hit: MirrorSearchHit, query: string, fallbackSpaceId: string): NormalizedSearchHit {
  const spaceId = hit.space_id || fallbackSpaceId
  return {
    key: `mirror:${spaceId}:${hit.item_id}`,
    domain: "mirror",
    id: hit.item_id,
    title: hit.title || hit.slug,
    path: formatMirrorHitPath(hit),
    spaceId,
    ...(hit.space_name ? { spaceName: hit.space_name } : {}),
    snippet: resolveMirrorHitSnippet(hit, query),
    matchType: hit.match_type ?? "keyword",
    ...(hit.updated_at ? { updatedAt: hit.updated_at } : {}),
    mirrorCategory: hit.category,
    mirrorStatus: hit.status,
  }
}

export function normalizeSearchResponseHits(
  response: SearchResponse | undefined,
  scope: SearchScope,
  query: string,
  fallbackSpaceId: string,
): NormalizedSearchHit[] {
  if (!response) return []
  if (scope === "wiki") {
    return (response.results ?? []).map((item) => fromWikiChunk(item, query, fallbackSpaceId))
  }
  if (scope === "archives") {
    return (response.archive_results ?? []).map((item) => fromArchiveHit(item, query, fallbackSpaceId))
  }
  if (scope === "mirror") {
    return (response.mirror_results ?? []).map((item) => fromMirrorHit(item, query, fallbackSpaceId))
  }

  if (Array.isArray(response.unified_results)) {
    return response.unified_results.map((entry) => {
      if (entry.domain === "wiki") {
        return fromWikiChunk(entry.item as SearchChunk, query, entry.space_id || fallbackSpaceId)
      }
      if (entry.domain === "archives") {
        return fromArchiveHit(entry.item as ArchiveSearchHit, query, entry.space_id || fallbackSpaceId)
      }
      return fromMirrorHit(entry.item as MirrorSearchHit, query, entry.space_id || fallbackSpaceId)
    })
  }

  // Fallback if backend returned per-domain arrays without unified_results
  return [
    ...(response.results ?? []).map((item) => fromWikiChunk(item, query, fallbackSpaceId)),
    ...(response.mirror_results ?? []).map((item) => fromMirrorHit(item, query, fallbackSpaceId)),
    ...(response.archive_results ?? []).map((item) => fromArchiveHit(item, query, fallbackSpaceId)),
  ]
}

export function hasMoreSearchResults(
  page: SearchResponse | undefined,
  scope: SearchScope,
): boolean {
  if (!page) return false
  if (scope === "all") {
    if (typeof page.unified_has_more === "boolean") {
      return page.unified_has_more
    }
    const offset = page.offset ?? 0
    const unifiedLen = page.unified_results?.length ?? 0
    if (typeof page.unified_total === "number") {
      return offset + unifiedLen < page.unified_total
    }
    return Boolean(page.has_more)
  }
  if (typeof page.unified_has_more === "boolean") {
    return page.unified_has_more
  }
  return Boolean(page.has_more)
}

export function nextSearchPageOffset(
  lastPage: SearchResponse | undefined,
  allPagesCount: number,
  scope: SearchScope,
  pageLimit: number,
): number | undefined {
  if (!hasMoreSearchResults(lastPage, scope)) return undefined
  const currentOffset = lastPage?.offset ?? Math.max(0, allPagesCount - 1) * pageLimit
  const currentLimit = lastPage?.limit ?? pageLimit
  return currentOffset + currentLimit
}

export function mergeSearchHitPages(
  existing: NormalizedSearchHit[],
  incoming: NormalizedSearchHit[],
): NormalizedSearchHit[] {
  if (existing.length === 0) return incoming
  const seen = new Set(existing.map((item) => item.key))
  const merged = [...existing]
  for (const item of incoming) {
    if (!seen.has(item.key)) {
      seen.add(item.key)
      merged.push(item)
    }
  }
  return merged
}

export function loadRecentSearches(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, MAX_RECENT_SEARCHES)
  } catch {
    return []
  }
}

export function saveRecentSearch(query: string): string[] {
  const clean = query.trim()
  if (!clean) return loadRecentSearches()
  const existing = loadRecentSearches().filter((item) => item.toLowerCase() !== clean.toLowerCase())
  const next = [clean, ...existing].slice(0, MAX_RECENT_SEARCHES)
  try {
    window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next))
  } catch {
    // ignore storage errors
  }
  return next
}

export function clearRecentSearches(): string[] {
  try {
    window.localStorage.removeItem(RECENT_SEARCHES_KEY)
  } catch {
    // ignore storage errors
  }
  return []
}
