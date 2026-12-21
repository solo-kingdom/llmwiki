import { describe, expect, it } from "vitest"
import {
  SITE_TITLE,
  formatDocumentTitle,
  isSpaceScopedTitleRoute,
  normalizeTitleParts,
  resolveRouteFallbackTitle,
} from "./document-title"

describe("document-title helpers", () => {
  it("formats single and multi-segment titles with site suffix", () => {
    expect(formatDocumentTitle("看板")).toBe(`看板 · ${SITE_TITLE}`)
    expect(formatDocumentTitle(["Redis 缓存排查", "知识"])).toBe(`Redis 缓存排查 · 知识 · ${SITE_TITLE}`)
    expect(formatDocumentTitle(["核心出价流程", "蓝图"])).toBe(`核心出价流程 · 蓝图 · ${SITE_TITLE}`)
  })

  it("normalizes whitespace, skips empty values, and deduplicates site or adjacent repeats", () => {
    expect(formatDocumentTitle("")).toBe(SITE_TITLE)
    expect(formatDocumentTitle(null)).toBe(SITE_TITLE)
    expect(formatDocumentTitle([null, "   ", undefined])).toBe(SITE_TITLE)
    expect(formatDocumentTitle(SITE_TITLE)).toBe(SITE_TITLE)
    expect(formatDocumentTitle(["  架构  总览 \n ", "蓝图", "蓝图", SITE_TITLE])).toBe(`架构 总览 · 蓝图 · ${SITE_TITLE}`)
    expect(normalizeTitleParts(["知识", "知识", "  "])).toEqual(["知识"])
  })

  it("appends space name when provided and avoids duplicating it", () => {
    expect(formatDocumentTitle(["知识总览"], { spaceName: "工作空间" })).toBe(`知识总览 · 工作空间 · ${SITE_TITLE}`)
    expect(formatDocumentTitle(["Redis 排障", "知识"], { spaceName: "工作空间" })).toBe(`Redis 排障 · 知识 · 工作空间 · ${SITE_TITLE}`)
    expect(formatDocumentTitle(["工作空间", "知识"], { spaceName: "工作空间" })).toBe(`工作空间 · 知识 · ${SITE_TITLE}`)
    expect(formatDocumentTitle(["知识总览"], { spaceName: SITE_TITLE })).toBe(`知识总览 · ${SITE_TITLE}`)
  })

  it("resolves fallback titles for every route family and 404", () => {
    expect(resolveRouteFallbackTitle("/")).toEqual(["看板"])
    expect(resolveRouteFallbackTitle("/wiki")).toEqual(["知识总览"])
    expect(resolveRouteFallbackTitle("/wiki/graph")).toEqual(["知识图谱"])
    expect(resolveRouteFallbackTitle("/wiki/doc-123")).toEqual(["知识"])
    expect(resolveRouteFallbackTitle("/wiki/folder/ops")).toEqual(["知识"])
    expect(resolveRouteFallbackTitle("/mirror")).toEqual(["蓝图总览"])
    expect(resolveRouteFallbackTitle("/mirror/architecture")).toEqual(["架构", "蓝图"])
    expect(resolveRouteFallbackTitle("/mirror/flows")).toEqual(["流程", "蓝图"])
    expect(resolveRouteFallbackTitle("/mirror/item/flow-1")).toEqual(["蓝图"])
    expect(resolveRouteFallbackTitle("/archives")).toEqual(["档案"])
    expect(resolveRouteFallbackTitle("/archives/file-1")).toEqual(["档案"])
    expect(resolveRouteFallbackTitle("/chat")).toEqual(["对话"])
    expect(resolveRouteFallbackTitle("/chat/session-1")).toEqual(["对话"])
    expect(resolveRouteFallbackTitle("/jobs")).toEqual(["摄入任务"])
    expect(resolveRouteFallbackTitle("/lint")).toEqual(["知识体检"])
    expect(resolveRouteFallbackTitle("/timeline")).toEqual(["时间线"])
    expect(resolveRouteFallbackTitle("/logs")).toEqual(["活动日志"])
    expect(resolveRouteFallbackTitle("/space/settings")).toEqual(["空间设置"])
    expect(resolveRouteFallbackTitle("/settings/models")).toEqual(["设置"])
    expect(resolveRouteFallbackTitle("/help/start")).toEqual(["帮助"])
    expect(resolveRouteFallbackTitle("/unknown/path")).toEqual(["页面不存在"])
  })

  it("identifies space-scoped routes accurately", () => {
    expect(isSpaceScopedTitleRoute("/wiki/doc-1")).toBe(true)
    expect(isSpaceScopedTitleRoute("/mirror/item/1")).toBe(true)
    expect(isSpaceScopedTitleRoute("/archives/file-1")).toBe(true)
    expect(isSpaceScopedTitleRoute("/space/settings")).toBe(true)
    expect(isSpaceScopedTitleRoute("/")).toBe(false)
    expect(isSpaceScopedTitleRoute("/settings/models")).toBe(false)
    expect(isSpaceScopedTitleRoute("/help/start")).toBe(false)
    expect(isSpaceScopedTitleRoute("/does-not-exist")).toBe(false)
  })
})
