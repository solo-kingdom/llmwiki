import { describe, expect, it } from "vitest"
import {
  domainToneClass,
  filterAncestorBreadcrumbs,
  previewChildFolders,
  resolveWikiPageTypeStats,
} from "./wiki-overview"
import type { DocumentListItem, OverviewFolderSummary } from "@/types"

function makeFolder(path: string, displayName: string): OverviewFolderSummary {
  return {
    path,
    display_name: displayName,
    description: "",
    sort_order: 0,
    direct_count: 1,
    total_count: 1,
  }
}

describe("wiki-overview helpers", () => {
  it("resolves non-zero page type stats in canonical order from API data", () => {
    const stats = resolveWikiPageTypeStats(
      { concept: 12, experience: 30, ledger: 0, entity: 8, custom: 2 },
      [],
      "zh",
    )
    expect(stats.map((s) => [s.key, s.label, s.count])).toEqual([
      ["experience", "经验", 30],
      ["concept", "概念", 12],
      ["entity", "实体", 8],
      ["custom", "custom", 2],
    ])
  })

  it("falls back to documents when API page_types is missing and skips archived/system pages", () => {
    const docs: DocumentListItem[] = [
      { id: "1", filename: "a.md", title: "A", path: "/wiki/a/", relative_path: "wiki/a/a.md", page_type: "concept", file_type: "md", page_count: 0, updated_at: "" },
      { id: "2", filename: "b.md", title: "B", path: "/wiki/a/", relative_path: "wiki/a/b.md", page_type: "concept", file_type: "md", page_count: 0, updated_at: "", archived_at: "2026-12-01" },
      { id: "3", filename: "_overview.md", title: "Ov", path: "/wiki/a/", relative_path: "wiki/a/_overview.md", page_type: "page", file_type: "md", page_count: 0, updated_at: "" },
    ]
    const stats = resolveWikiPageTypeStats(undefined, docs, "en")
    expect(stats.map((s) => [s.key, s.label, s.count])).toEqual([
      ["concept", "Concept", 1],
    ])
  })

  it("caps preview child folders and reports overflow count", () => {
    const folders = [
      makeFolder("a/1", "一"),
      makeFolder("a/2", "二"),
      makeFolder("a/3", "三"),
      makeFolder("a/4", "四"),
      makeFolder("a/5", "五"),
    ]
    const res = previewChildFolders(folders, 3)
    expect(res.visible.map((f) => f.path)).toEqual(["a/1", "a/2", "a/3"])
    expect(res.overflow).toBe(2)
  })

  it("filters current folder out of ancestor breadcrumbs", () => {
    const crumbs = filterAncestorBreadcrumbs(
      [
        { path: "system-network", display_name: "系统与网络" },
        { path: "system-network/proxy-dns", display_name: "代理与 DNS" },
      ],
      "system-network/proxy-dns",
    )
    expect(crumbs).toEqual([
      { label: "知识", to: "/wiki" },
      { label: "系统与网络", to: "/wiki/folder/system-network" },
    ])
  })

  it("cycles domain tone classes safely", () => {
    expect(domainToneClass(0)).toBe("llmwiki-tone-indigo")
    expect(domainToneClass(7)).toBe("llmwiki-tone-indigo")
  })
})
