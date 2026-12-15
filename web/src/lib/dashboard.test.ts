import { describe, expect, it } from "vitest"
import {
  buildDashboardAttentionItems,
  buildHealthIndicators,
  buildHeatmapWeeks,
  dashboardChangeTitle,
  dashboardFolderLabel,
  dashboardJobTitle,
  dashboardPageTitle,
  dashboardSpaceAlerts,
  dashboardSpaceRecentLabel,
  formatActivityDateLabel,
  heatmapIntensityLevel,
  nonZeroPageTypes,
  resolveDashboardFolderNames,
  resolveDashboardItemSpaceId,
  resolveDashboardSpaces,
  resolveDefaultOpsTab,
  resolveOpsTabAction,
  toggleDashboardSpaceSelection,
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

  it("maps 90-day heatmap intensities and aligns dates into Sunday-first week columns", () => {
    expect(heatmapIntensityLevel(0, 10)).toBe(0)
    expect(heatmapIntensityLevel(1, 10)).toBe(1)
    expect(heatmapIntensityLevel(5, 10)).toBe(2)
    expect(heatmapIntensityLevel(7, 10)).toBe(3)
    expect(heatmapIntensityLevel(10, 10)).toBe(4)

    // Build 90 consecutive UTC days starting 2026-09-14 (Monday, weekday 1)
    const start = new Date("2026-09-14T00:00:00Z")
    const points = Array.from({ length: 90 }, (_, idx) => {
      const d = new Date(start.getTime() + idx * 86_400_000)
      const date = d.toISOString().slice(0, 10)
      const created = idx % 5 === 0 ? 2 : 0
      const updated = idx % 3 === 0 ? 1 : 0
      return { date, created, updated, total: created + updated }
    })

    const weeks = buildHeatmapWeeks(points)
    expect(weeks.length).toBeGreaterThanOrEqual(13)
    expect(weeks.length).toBeLessThanOrEqual(14)
    // First column starts on Monday so Sunday slot [0] is null and Monday slot [1] is 2026-09-14
    expect(weeks[0]![0]).toBeNull()
    expect(weeks[0]![1]?.date).toBe("2026-09-14")
    const flattened = weeks.flat().filter((c) => c !== null)
    expect(flattened).toHaveLength(90)
    for (const cell of flattened) {
      const expectedWeekday = new Date(`${cell.date}T00:00:00Z`).getUTCDay()
      expect(cell.weekday).toBe(expectedWeekday)
    }
  })

  it("builds clickable health indicators with tones and routes", () => {
    expect(buildHealthIndicators(undefined)).toEqual([])

    const indicators = buildHealthIndicators({
      verified_ratio: 0.75,
      orphan_count: 3,
      overdue_count: 2,
      dirty_archive_count: 1,
      untracked_archive_count: 4,
    })
    expect(indicators).toEqual([
      { key: "verified", label: "已验证率", valueText: "75%", to: "/lint", tone: "ok" },
      { key: "orphan", label: "孤立页", valueText: "3", to: "/wiki/graph?orphans=1", tone: "warning" },
      { key: "overdue", label: "逾期复审", valueText: "2", to: "/lint?code=review_overdue", tone: "danger" },
      { key: "dirty", label: "待同步档案", valueText: "1", to: "/archives", tone: "warning" },
      { key: "untracked", label: "未纳管档案", valueText: "4", to: "/archives", tone: "neutral" },
    ])
  })

  it("builds actionable attention items and maps ops tabs to exact routes", () => {
    expect(buildDashboardAttentionItems(undefined, undefined)).toEqual([])
    expect(
      buildDashboardAttentionItems(
        { reviews_pending: 0, jobs_failed: 0, review_overdue: 0 },
        { overdue_count: 0, dirty_archive_count: 0 },
      ),
    ).toEqual([])
    expect(
      buildDashboardAttentionItems(
        { reviews_pending: 2, jobs_failed: 1, review_overdue: 3 },
        { overdue_count: 3, dirty_archive_count: 4 },
      ),
    ).toEqual([
      { key: "reviews", label: "待评审 2 项", count: 2, to: "/reviews", tone: "warning" },
      { key: "failed_jobs", label: "失败任务 1 项", count: 1, to: "/jobs?status=failed", tone: "danger" },
      { key: "overdue", label: "逾期复核 3 页", count: 3, to: "/lint?code=review_overdue", tone: "warning" },
      { key: "dirty_archives", label: "待同步档案 4 份", count: 4, to: "/archives", tone: "primary" },
    ])

    expect(resolveDefaultOpsTab(0)).toBe("jobs")
    expect(resolveDefaultOpsTab(2)).toBe("reviews")
    expect(resolveOpsTabAction("jobs")).toEqual({ label: "查看任务", to: "/jobs" })
    expect(resolveOpsTabAction("reviews")).toEqual({ label: "查看评审", to: "/reviews" })
    expect(resolveOpsTabAction("archives")).toEqual({ label: "查看档案", to: "/archives" })
    expect(resolveOpsTabAction("overdue")).toEqual({ label: "查看逾期", to: "/lint?code=review_overdue" })
  })

  it("toggles space selection and resolves item space id and folder names", () => {
    expect(toggleDashboardSpaceSelection(null, "default")).toBe("default")
    expect(toggleDashboardSpaceSelection("default", "work")).toBe("work")
    expect(toggleDashboardSpaceSelection("work", "work")).toBeNull()
    expect(toggleDashboardSpaceSelection("work", "  ")).toBeNull()

    expect(resolveDashboardItemSpaceId("work", null)).toBe("work")
    expect(resolveDashboardItemSpaceId(undefined, "default")).toBe("default")
    expect(resolveDashboardItemSpaceId("  ", null)).toBeUndefined()

    const folderData = {
      folder_names: { concepts: "默认概念" },
      folder_names_by_space: {
        work: { concepts: "工作概念" },
      },
    }
    expect(resolveDashboardFolderNames(folderData, "work")).toEqual({ concepts: "工作概念" })
    expect(resolveDashboardFolderNames(folderData, "other")).toEqual({ concepts: "默认概念" })
    expect(resolveDashboardFolderNames(folderData, undefined)).toEqual({ concepts: "默认概念" })
  })
})
