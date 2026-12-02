import { describe, expect, it } from "vitest"
import {
  dashboardChangeTitle,
  dashboardFolderLabel,
  dashboardJobTitle,
  dashboardPageTitle,
  dashboardSpaceAlerts,
  dashboardSpaceRecentLabel,
  formatActivityDateLabel,
  nonZeroPageTypes,
  resolveDashboardSpaces,
} from "./dashboard"

describe("dashboard helpers", () => {
  it("formats page title and strips .md fallback", () => {
    expect(dashboardPageTitle({ title: "代理配置", filename: "proxy.md" })).toBe("代理配置")
    expect(dashboardPageTitle({ title: "", filename: "proxy.md" })).toBe("proxy")
    expect(dashboardPageTitle({ title: "", filename: "" })).toBe("未命名页面")
  })

  it("formats folder labels with custom names and zh fallback", () => {
    expect(dashboardFolderLabel("", "zh", {})).toBe("根目录")
    expect(dashboardFolderLabel("concepts", "zh", {})).toBe("概念")
    expect(dashboardFolderLabel("concepts", "en", {})).toBe("Concepts")
    expect(dashboardFolderLabel("custom-dir", "zh", { "custom-dir": "自定义目录" })).toBe("自定义目录")
  })

  it("formats change and job titles with sensible fallbacks", () => {
    expect(dashboardChangeTitle({ kind: "ingest", summary: "写入 2 页", source_filename: "a.md" })).toBe("写入 2 页")
    expect(dashboardChangeTitle({ kind: "ingest", summary: "", source_filename: "a.md" })).toBe("a.md")
    expect(dashboardChangeTitle({ kind: "ingest", summary: "", source_filename: "" })).toBe("摄入")

    expect(dashboardJobTitle({ source_path: "notes/a.md", source_ref: "", result_summary: "", input_type: "text" })).toBe(
      "notes/a.md",
    )
    expect(dashboardJobTitle({ source_path: "", source_ref: "", result_summary: "完成", input_type: "text" })).toBe(
      "完成",
    )
  })

  it("formats activity date and filters non-zero page types", () => {
    expect(formatActivityDateLabel("2026-12-01")).toBe("12/1")
    expect(nonZeroPageTypes({ concept: 5, entity: 0, experience: 8 })).toEqual([
      ["experience", 8],
      ["concept", 5],
    ])
  })

  it("resolves space overviews with fallback and formats recent/alert summaries", () => {
    const resolved = resolveDashboardSpaces(undefined, [
      {
        id: "work",
        name: "工作空间",
        description: "工作",
        kind: "private",
        visibility: "private",
        allow_public: false,
        sort_order: 1,
        role: "rw",
        mounted_space_ids: [],
      },
    ])
    expect(resolved).toHaveLength(1)
    expect(resolved[0]).toMatchObject({ id: "work", name: "工作空间", wiki_active: 0, archive_files: 0 })

    expect(dashboardSpaceRecentLabel({ recent_created_pages: 2, recent_updated_pages: 5 }, 7)).toBe(
      "近 7 天 +2 新建 · 5 更新",
    )
    expect(dashboardSpaceRecentLabel({ recent_created_pages: 0, recent_updated_pages: 3 }, 30)).toBe(
      "近 30 天 3 更新",
    )
    expect(dashboardSpaceRecentLabel({ recent_created_pages: 0, recent_updated_pages: 0 }, 7)).toBe("")

    expect(
      dashboardSpaceAlerts({ jobs_running: 1, reviews_pending: 2, jobs_failed: 1, review_overdue: 3 }),
    ).toEqual([
      { key: "running", label: "摄入中 1", tone: "primary" },
      { key: "pending", label: "待评审 2", tone: "warning" },
      { key: "failed", label: "失败 1", tone: "danger" },
      { key: "overdue", label: "逾期 3", tone: "warning" },
    ])
    expect(
      dashboardSpaceAlerts({ jobs_running: 0, reviews_pending: 0, jobs_failed: 0, review_overdue: 0 }),
    ).toEqual([])
  })
})
