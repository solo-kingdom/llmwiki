import { describe, expect, it } from "vitest"
import {
  ARCHIVE_MATCH_LABELS,
  hasMoreSearchResults,
  isImeComposingEvent,
  matchTypeBadgeLabel,
  mergeSearchHitPages,
  nextSearchPageOffset,
  normalizeSearchResponseHits,
  resolveApiSearchModeAndMatch,
  resolveSearchSpaceOptions,
  type NormalizedSearchHit,
} from "./global-search-helpers"
import type { SearchResponse, SpaceSummary, UnifiedSearchResult } from "@/types"

const SPACE_A: SpaceSummary = {
  id: "space-a",
  name: "个人空间",
  description: "",
  kind: "private",
  visibility: "private",
  allow_public: false,
  sort_order: 0,
  role: "admin",
  mounted_space_ids: ["shared-1"],
}

const SPACE_SHARED: SpaceSummary = {
  id: "shared-1",
  name: "共享空间",
  description: "",
  kind: "shared",
  visibility: "private",
  allow_public: false,
  sort_order: 1,
  role: "r",
  mounted_space_ids: [],
}

describe("global-search-helpers", () => {
  it("detects IME composing events safely", () => {
    expect(isImeComposingEvent({ isComposing: true, keyCode: 13 })).toBe(true)
    expect(isImeComposingEvent({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(isImeComposingEvent({ isComposing: false, keyCode: 13 })).toBe(false)
  })

  it("maps preset modes and space scopes to API search options", () => {
    expect(resolveApiSearchModeAndMatch("hybrid")).toEqual({ mode: "hybrid", match: "fuzzy" })
    expect(resolveApiSearchModeAndMatch("phrase")).toEqual({ mode: "keyword", match: "phrase" })
    expect(resolveSearchSpaceOptions("current", SPACE_A, [SPACE_A, SPACE_SHARED])).toEqual({
      include_mounts: false,
    })
    expect(resolveSearchSpaceOptions("mounts", SPACE_A, [SPACE_A, SPACE_SHARED])).toEqual({
      include_mounts: true,
    })
    expect(resolveSearchSpaceOptions("all", SPACE_A, [SPACE_A, SPACE_SHARED])).toEqual({
      include_mounts: false,
      spaces: ["space-a", "shared-1"],
    })
  })

  it("includes archive title label and hybrid/semantic/keyword labels", () => {
    expect(ARCHIVE_MATCH_LABELS.title).toBe("标题")
    expect(matchTypeBadgeLabel("archives", "title")).toBe("标题")
    expect(matchTypeBadgeLabel("wiki", "hybrid")).toBe("混合")
    expect(matchTypeBadgeLabel("wiki", "semantic")).toBe("语义")
    expect(matchTypeBadgeLabel("mirror", "keyword")).toBe("关键词")
  })

  it("normalizes unified_results and deduplicates paginated pages", () => {
    const response: SearchResponse = {
      query: "检索",
      scope: "all",
      results: [],
      unified_results: [
        {
          domain: "wiki",
          id: "doc-1",
          title: "混合检索架构",
          path: "wiki/arch/search.md",
          space_id: "space-a",
          space_name: "个人空间",
          snippet: "使用 RRF 融合关键词与向量检索",
          score: 0.9,
          domain_score: 0.9,
          match_type: "hybrid",
          item: {
            document_id: "doc-1",
            space_id: "space-a",
            space_name: "个人空间",
            content: "使用 RRF 融合关键词与向量检索",
            snippet: "使用 RRF 融合关键词与向量检索",
            page: 0,
            header_breadcrumb: "架构 > 融合算法",
            chunk_index: 0,
            filename: "search.md",
            title: "混合检索架构",
            path: "/wiki/arch/",
            relative_path: "wiki/arch/search.md",
            file_type: "md",
            page_type: "concept",
            score: 0.9,
            match_type: "hybrid",
          },
        },
        {
          domain: "archives",
          id: "arch-1",
          title: "检索调研笔记",
          path: "notes/search.md",
          space_id: "shared-1",
          space_name: "共享空间",
          snippet: "归档原文命中",
          score: 0.6,
          domain_score: 0.6,
          match_type: "title",
          item: {
            space_id: "shared-1",
            space_name: "共享空间",
            match_type: "title",
            snippet: "归档原文命中",
            score: 0.6,
            file: {
              id: "arch-1",
              folder_path: "notes",
              filename: "search.md",
              title: "检索调研笔记",
              relative_path: "notes/search.md",
              media_type: "text/markdown",
              kind: "markdown",
              size: 1200,
              sha256: "abc",
              storage_backend: "db",
              storage_key: "",
              origin: "upload",
              source_ref: "",
              ingest_job_id: "",
              created_at: "",
              updated_at: "",
            },
          },
        },
      ],
    }

    const page1 = normalizeSearchResponseHits(response, "all", "检索", "space-a")
    expect(page1).toHaveLength(2)
    expect(page1[0]?.sectionSlug).toBe("融合算法")
    expect(page1[0]?.matchType).toBe("hybrid")
    expect(page1[1]?.domain).toBe("archives")
    expect(page1[1]?.spaceId).toBe("shared-1")

    const merged = mergeSearchHitPages(page1, [page1[0]!, { ...page1[1]!, key: "archives:shared-1:arch-2", id: "arch-2" }])
    expect(merged).toHaveLength(3)
  })

  it("paginates multi-domain unified results with zero drops across 7/7/11=25, 29/11/9=49, and 55/30/0=85 (limit=20)", () => {
    const buildPool = (wikiCount: number, archiveCount: number, mirrorCount: number, duplicateScores = false) => {
      const items: UnifiedSearchResult[] = []
      for (let i = 0; i < wikiCount; i += 1) {
        const id = `wiki-${i}`
        items.push({
          domain: "wiki",
          id,
          title: `Wiki ${i}`,
          path: `wiki/dev/doc-${i}.md`,
          space_id: "space-a",
          snippet: `wiki snippet ${i}`,
          score: duplicateScores ? 0.5 : 1 - i * 0.001,
          domain_score: 1,
          match_type: "keyword",
          item: {
            document_id: id,
            space_id: "space-a",
            content: `wiki body ${i}`,
            snippet: `wiki snippet ${i}`,
            page: 0,
            header_breadcrumb: "",
            chunk_index: 0,
            filename: `doc-${i}.md`,
            title: `Wiki ${i}`,
            path: "/wiki/dev/",
            relative_path: `wiki/dev/doc-${i}.md`,
            file_type: "md",
            score: 1,
            match_type: "keyword",
          },
        })
      }
      for (let i = 0; i < archiveCount; i += 1) {
        const id = `arch-${i}`
        items.push({
          domain: "archives",
          id,
          title: `Archive ${i}`,
          path: `notes/arch-${i}.md`,
          space_id: "space-a",
          snippet: `archive snippet ${i}`,
          score: duplicateScores ? 0.5 : 0.99 - i * 0.001,
          domain_score: 1,
          match_type: "content",
          item: {
            space_id: "space-a",
            match_type: "content",
            snippet: `archive snippet ${i}`,
            score: 1,
            file: {
              id,
              folder_path: "notes",
              filename: `arch-${i}.md`,
              title: `Archive ${i}`,
              relative_path: `notes/arch-${i}.md`,
              media_type: "text/markdown",
              kind: "markdown",
              size: 120,
              sha256: `sha-${i}`,
              storage_backend: "db",
              storage_key: "",
              origin: "upload",
              source_ref: "",
              ingest_job_id: "",
              created_at: "",
              updated_at: "",
            },
          },
        })
      }
      for (let i = 0; i < mirrorCount; i += 1) {
        const id = `mirror-${i}`
        items.push({
          domain: "mirror",
          id,
          title: `Mirror ${i}`,
          path: `canvas/flow-${i}`,
          space_id: "space-a",
          snippet: `mirror snippet ${i}`,
          score: duplicateScores ? 0.5 : 0.98 - i * 0.001,
          domain_score: 1,
          match_type: "keyword",
          item: {
            item_id: id,
            space_id: "space-a",
            category: "canvas",
            folder_path: "",
            slug: `flow-${i}`,
            title: `Mirror ${i}`,
            subtitle: "",
            plain: `mirror snippet ${i}`,
            status: "verified",
            tags: [],
            snippet: `mirror snippet ${i}`,
            score: 1,
            updated_at: "",
          },
        })
      }
      return items
    }

    const paginateAll = (
      wikiCount: number,
      archiveCount: number,
      mirrorCount: number,
      opts: { omitUnifiedHasMore?: boolean; duplicateScores?: boolean } = {},
    ) => {
      const pool = buildPool(wikiCount, archiveCount, mirrorCount, opts.duplicateScores)
      const limit = 20
      let offset: number | undefined = 0
      let pagesFetched = 0
      let merged: NormalizedSearchHit[] = []

      while (offset !== undefined) {
        const slice = pool.slice(offset, offset + limit)
        const perDomainHasMore =
          offset + limit < wikiCount || offset + limit < archiveCount || offset + limit < mirrorCount
        const unifiedHasMore = offset + slice.length < pool.length
        const page: SearchResponse = {
          query: "test",
          scope: "all",
          results: [],
          total: wikiCount,
          archive_total: archiveCount,
          mirror_total: mirrorCount,
          unified_results: slice,
          unified_total: pool.length,
          limit,
          offset,
          has_more: perDomainHasMore,
          ...(opts.omitUnifiedHasMore ? {} : { unified_has_more: unifiedHasMore }),
        }
        pagesFetched += 1
        merged = mergeSearchHitPages(merged, normalizeSearchResponseHits(page, "all", "test", "space-a"))
        offset = nextSearchPageOffset(page, pagesFetched, "all", limit)
      }
      return { merged, pagesFetched, expectedTotal: pool.length }
    }

    // 7/7/11 = 25 (per-domain has_more is false on page 1, but unified_has_more is true!)
    const case25 = paginateAll(7, 7, 11)
    expect(case25.pagesFetched).toBe(2)
    expect(case25.merged).toHaveLength(25)

    // Older server fallback without unified_has_more still returns all 25
    const case25Legacy = paginateAll(7, 7, 11, { omitUnifiedHasMore: true })
    expect(case25Legacy.pagesFetched).toBe(2)
    expect(case25Legacy.merged).toHaveLength(25)

    // 29/11/9 = 49
    const case49 = paginateAll(29, 11, 9)
    expect(case49.pagesFetched).toBe(3)
    expect(case49.merged).toHaveLength(49)

    // 55/30/0 = 85
    const case85 = paginateAll(55, 30, 0)
    expect(case85.pagesFetched).toBe(5)
    expect(case85.merged).toHaveLength(85)

    // Duplicate scores across domains preserve all items deterministically
    const caseDupScores = paginateAll(7, 7, 11, { duplicateScores: true })
    expect(caseDupScores.merged).toHaveLength(25)

    // Single domain (wiki only = 23)
    const caseSingle = paginateAll(23, 0, 0)
    expect(caseSingle.pagesFetched).toBe(2)
    expect(caseSingle.merged).toHaveLength(23)

    // Empty page stops cleanly
    const emptyPage: SearchResponse = {
      query: "none",
      scope: "all",
      results: [],
      unified_results: [],
      unified_total: 0,
      limit: 20,
      offset: 0,
      has_more: false,
      unified_has_more: false,
    }
    expect(normalizeSearchResponseHits(emptyPage, "all", "none", "space-a")).toEqual([])
    expect(hasMoreSearchResults(emptyPage, "all")).toBe(false)
    expect(nextSearchPageOffset(emptyPage, 1, "all", 20)).toBeUndefined()
  })

  it("deduplicates overlapping hits across pages cleanly", () => {
    const page1 = buildSyntheticHits(["wiki:s1:d1", "wiki:s1:d2", "mirror:s1:m1"])
    const page2 = buildSyntheticHits(["mirror:s1:m1", "archives:s1:a1", "wiki:s1:d2", "wiki:s1:d3"])
    const merged = mergeSearchHitPages(page1, page2)
    expect(merged.map((h) => h.key)).toEqual([
      "wiki:s1:d1",
      "wiki:s1:d2",
      "mirror:s1:m1",
      "archives:s1:a1",
      "wiki:s1:d3",
    ])
  })
})

function buildSyntheticHits(keys: string[]): NormalizedSearchHit[] {
  return keys.map((key) => {
    const [domain, spaceId, id] = key.split(":") as ["wiki" | "archives" | "mirror", string, string]
    return {
      key,
      domain,
      id,
      title: id,
      path: `${domain}/${id}`,
      spaceId,
      snippet: "",
      matchType: "keyword",
    }
  })
}
