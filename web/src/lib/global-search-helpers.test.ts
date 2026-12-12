import { describe, expect, it } from "vitest"
import {
  ARCHIVE_MATCH_LABELS,
  isImeComposingEvent,
  matchTypeBadgeLabel,
  mergeSearchHitPages,
  normalizeSearchResponseHits,
  resolveApiSearchModeAndMatch,
  resolveSearchSpaceOptions,
} from "./global-search-helpers"
import type { SearchResponse, SpaceSummary } from "@/types"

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
})
