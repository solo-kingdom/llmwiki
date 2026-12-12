import { describe, expect, it } from "vitest"
import {
  buildBlueprintLinkIndex,
  buildMirrorItemTargetUrl,
  buildWikiLinkIndex,
  detectWikilinkTrigger,
  linkifyWikilinks,
  parseBlueprintLinkTarget,
  parseCommaList,
  prepareWikiMarkdown,
  resolveBlueprintLinkTarget,
  resolveRefToDocId,
  resolveWikiLinkTarget,
} from "./wiki-links"

const DOCS = [
  {
    id: "doc-rag",
    filename: "hybrid_search.md",
    title: "混合检索指南",
    path: "/wiki/engineering/",
    relative_path: "wiki/engineering/hybrid_search.md",
    aliases: ["Hybrid Search", "RRF 检索"],
  },
  {
    id: "doc-pg",
    filename: "postgres-pgvector.md",
    title: "PostgreSQL 向量索引",
    path: "/wiki/infra/",
    relative_path: "wiki/infra/postgres-pgvector.md",
    aliases: ["pgvector"],
  },
]

describe("wiki-links helpers", () => {
  it("resolves links by relative path, filename, title, alias, slug, and section anchor", () => {
    const index = buildWikiLinkIndex(DOCS)

    expect(resolveWikiLinkTarget("engineering/hybrid_search", index)).toEqual({
      docId: "doc-rag",
      sectionSlug: "",
    })
    expect(resolveWikiLinkTarget("混合检索指南", index)).toEqual({
      docId: "doc-rag",
      sectionSlug: "",
    })
    expect(resolveWikiLinkTarget("Hybrid Search#打分 公式", index)).toEqual({
      docId: "doc-rag",
      sectionSlug: "打分-公式",
    })
    expect(resolveWikiLinkTarget("hybrid search", index)).toEqual({
      docId: "doc-rag",
      sectionSlug: "",
    })
    expect(resolveWikiLinkTarget("pgvector#HNSW 参数", index)).toEqual({
      docId: "doc-pg",
      sectionSlug: "hnsw-参数",
    })
    expect(resolveWikiLinkTarget("unknown-page", index)).toBeNull()
  })

  it("linkifies [[Page#Section]] and [[Page#Section|Label]] while preserving code blocks and inline code", () => {
    const index = buildWikiLinkIndex(DOCS)
    const md = [
      "参考 [[混合检索指南#融合策略]] 与 [[pgvector#索引调优|向量调优]]。",
      "本地锚点 [[#注意事项]]，行内代码 `[[混合检索指南]]` 不转换。",
      "```md",
      "[[混合检索指南]]",
      "```",
    ].join("\n")

    const out = linkifyWikilinks(md, index, "work")
    expect(out).toContain(
      "[混合检索指南#融合策略](/wiki/doc-rag?section=%E8%9E%8D%E5%90%88%E7%AD%96%E7%95%A5&space=work#%E8%9E%8D%E5%90%88%E7%AD%96%E7%95%A5)",
    )
    expect(out).toContain(
      "[向量调优](/wiki/doc-pg?section=%E7%B4%A2%E5%BC%95%E8%B0%83%E4%BC%98&space=work#%E7%B4%A2%E5%BC%95%E8%B0%83%E4%BC%98)",
    )
    expect(out).toContain("[注意事项](#%E6%B3%A8%E6%84%8F%E4%BA%8B%E9%A1%B9)")
    expect(out).toContain("`[[混合检索指南]]`")
    expect(out).toContain("```md\n[[混合检索指南]]\n```")
  })

  it("strips frontmatter, duplicate title, and demotes headings in prepareWikiMarkdown", () => {
    const index = buildWikiLinkIndex(DOCS)
    const raw = [
      "---",
      "title: 混合检索指南",
      "type: concept",
      "---",
      "# 混合检索指南",
      "## 概述",
      "详见 [[pgvector]]。",
    ].join("\n")
    const prepared = prepareWikiMarkdown(raw, "混合检索指南", index)
    expect(prepared).not.toContain("type: concept")
    expect(prepared).not.toContain("# 混合检索指南")
    expect(prepared).toContain("### 概述")
    expect(prepared).toContain("[pgvector](/wiki/doc-pg)")
  })

  it("resolves backlink/forward reference summaries with or without document_id", () => {
    const index = buildWikiLinkIndex(DOCS)
    expect(resolveRefToDocId({ document_id: "explicit-id", path: "/x", filename: "x.md" }, index)).toBe("explicit-id")
    expect(resolveRefToDocId({ path: "/wiki/infra/", filename: "postgres-pgvector.md" }, index)).toBe("doc-pg")
  })

  it("detects active [[ wikilink trigger and parses comma lists", () => {
    expect(detectWikilinkTrigger("查看 [[混合", 7)).toEqual({ start: 3, query: "混合" })
    expect(detectWikilinkTrigger("已完成 [[混合]] 下一段", 14)).toBeNull()
    expect(detectWikilinkTrigger("跨行 [[混合\n下一行", 11)).toBeNull()
    expect(parseCommaList("架构, 检索，架构, pgvector\n  ")).toEqual(["架构", "检索", "pgvector"])
  })

  it("parses and linkifies [[blueprint:...]] and [[mirror:...]] links into /mirror/item/:id URLs", () => {
    expect(parseBlueprintLinkTarget("blueprint:entities/order")).toEqual({
      category: "entities",
      slug: "order",
    })
    expect(parseBlueprintLinkTarget("mirror:configs/rate-limit#timeout")).toEqual({
      category: "configs",
      slug: "rate-limit",
    })
    expect(parseBlueprintLinkTarget("engineering/hybrid_search")).toBeNull()

    const bpIndex = buildBlueprintLinkIndex([
      { id: "item-order", category: "entities", slug: "order", title: "订单主表" },
      { id: "item-cfg", category: "configs", slug: "rate-limit", title: "限流配置" },
    ])
    expect(resolveBlueprintLinkTarget("blueprint:entities/order", bpIndex)?.id).toBe("item-order")
    expect(buildMirrorItemTargetUrl("item-order", "work")).toBe("/mirror/item/item-order?space=work")

    const md = [
      "主实体见 [[blueprint:entities/order]] 与 [[mirror:configs/rate-limit|网关限流]]。",
      "未登记蓝图 [[blueprint:enums/missing-status|缺失状态]]。",
      "行内代码 `[[blueprint:entities/order]]` 不转换。",
      "```ts",
      "const ref = '[[blueprint:entities/order]]'",
      "```",
    ].join("\n")

    const out = linkifyWikilinks(md, buildWikiLinkIndex(DOCS), "work", bpIndex)
    expect(out).toContain("[订单主表](/mirror/item/item-order?space=work)")
    expect(out).toContain("[网关限流](/mirror/item/item-cfg?space=work)")
    expect(out).toContain("[缺失状态](blueprint:enums/missing-status)")
    expect(out).toContain("`[[blueprint:entities/order]]`")
    expect(out).toContain("```ts\nconst ref = '[[blueprint:entities/order]]'\n```")
  })
})
