import { describe, expect, it } from "vitest"
import {
  buildContentSnippet,
  cleanMarkdownForSnippet,
  extractLastHeadingSlug,
  formatMirrorHitPath,
  headingSlugify,
  nextMirrorCategoryFilter,
  resolveMirrorHitSnippet,
  splitHighlightSegments,
  stripFrontmatterText,
} from "./search-snippet"

describe("search-snippet helpers", () => {
  it("strips YAML frontmatter and cleans markdown syntax", () => {
    const raw = `---
title: Test
type: concept
---

# Heading

See [[wiki/concepts/rag.md|RAG]] and [docs](https://example.com) for \`hybrid_search\`.`
    expect(stripFrontmatterText(raw)).not.toContain("type: concept")
    const cleaned = cleanMarkdownForSnippet(raw)
    expect(cleaned).toBe("Heading See RAG and docs for hybrid_search.")
  })

  it("centers snippet around matched query and adds ellipsis", () => {
    const raw = `${"Intro context ".repeat(12)}PostgreSQL pg_trgm accelerates Chinese substring search.${" tail".repeat(12)}`
    const snippet = buildContentSnippet(raw, "pg_trgm", 72)
    expect(snippet).toContain("pg_trgm")
    expect(snippet.startsWith("…")).toBe(true)
    expect(snippet.endsWith("…")).toBe(true)
  })

  it("splits highlight segments safely with regex special characters", () => {
    const segs = splitHighlightSegments("Use C++ (v2) for C++ engine", "c++")
    expect(segs).toEqual([
      { text: "Use ", match: false },
      { text: "C++", match: true },
      { text: " (v2) for ", match: false },
      { text: "C++", match: true },
      { text: " engine", match: false },
    ])
  })

  it("toggles Mirror category filter chips and resets to all on second click", () => {
    expect(nextMirrorCategoryFilter("all", "flows")).toBe("flows")
    expect(nextMirrorCategoryFilter("flows", "entities")).toBe("entities")
    expect(nextMirrorCategoryFilter("entities", "entities")).toBe("all")
    expect(nextMirrorCategoryFilter("entities", "all")).toBe("all")
  })

  it("formats Mirror hit path and resolves fallback snippets", () => {
    expect(formatMirrorHitPath({ folder_path: "/core/order/", slug: "offer-fusion" })).toBe(
      "core/order / offer-fusion",
    )
    expect(formatMirrorHitPath({ folder_path: "", slug: "exp-group-id" })).toBe("exp-group-id")

    expect(
      resolveMirrorHitSnippet(
        { snippet: "命中片段", subtitle: "副标题", plain: "正文" },
        "命中",
      ),
    ).toBe("命中片段")
    expect(
      resolveMirrorHitSnippet(
        { snippet: "   ", subtitle: "核心副标题", plain: "正文" },
        "核心",
      ),
    ).toBe("核心副标题")
    expect(
      resolveMirrorHitSnippet(
        { snippet: "", subtitle: "", plain: "## 概述\n用于校验 `order_id` 生成规则" },
        "order_id",
      ),
    ).toBe("概述 用于校验 order_id 生成规则")
  })

  it("supports mixed English/Chinese tokenization and Chinese 2-gram fallback highlighting", () => {
    const fallbackSegs = splitHighlightSegments("这里介绍了向量索引和检索优化方案", "向量检索")
    const matchedTexts = fallbackSegs.filter((s) => s.match).map((s) => s.text)
    expect(matchedTexts).toEqual(["向量", "检索"])

    const exactSegs = splitHighlightSegments("这里介绍了向量检索原理", "向量检索")
    expect(exactSegs.filter((s) => s.match).map((s) => s.text)).toEqual(["向量检索"])

    const mixedSegs = splitHighlightSegments("支持 pg_trgm 中文分词与混合检索", "pg_trgm混合检索")
    expect(mixedSegs.filter((s) => s.match).map((s) => s.text)).toEqual(["pg_trgm", "混合检索"])
  })

  it("extracts last heading slug from chunk header_breadcrumb consistently", () => {
    expect(headingSlugify("核心架构 / Hybrid Search")).toBe("核心架构-hybrid-search")
    expect(extractLastHeadingSlug("系统设计 > 检索内核 > 混合打分")).toBe("混合打分")
    expect(extractLastHeadingSlug("")).toBe("")
  })
})
