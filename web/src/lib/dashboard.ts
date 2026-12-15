import { formatFolderPathLabel, resolveUiLang } from "@/lib/folder-labels"
import { statusEntry } from "@/lib/vocab"
import type {
  DashboardChangeItem,
  DashboardHealthSummary,
  DashboardHeatmapPoint,
  DashboardJobItem,
  DashboardPageItem,
  DashboardSpaceOverview,
  DashboardSummary,
  SpaceSummary,
} from "@/types"

export function dashboardPageTitle(page: Pick<DashboardPageItem, "title" | "filename">): string {
  const title = page.title.trim()
  if (title) return title
  return page.filename.replace(/\.md$/i, "") || "未命名页面"
}

export function dashboardFolderLabel(
  folderPath: string,
  uiLanguage: string | undefined,
  folderNames: Record<string, string> | undefined,
): string {
  const clean = folderPath.trim()
  if (!clean) return "根目录"
  const folderMap = new Map<string, { display_name?: string | null }>()
  if (folderNames) {
    for (const [k, v] of Object.entries(folderNames)) {
      folderMap.set(k, { display_name: v })
    }
  }
  return formatFolderPathLabel(clean, resolveUiLang(uiLanguage), folderMap) || clean
}

export function dashboardChangeTitle(change: Pick<DashboardChangeItem, "kind" | "summary" | "source_filename">): string {
  const summary = change.summary.trim()
  if (summary) return summary
  const source = change.source_filename.trim()
  if (source) return source
  return statusEntry(change.kind).label
}

export function dashboardJobTitle(
  job: Pick<DashboardJobItem, "source_path" | "source_ref" | "result_summary" | "input_type">,
): string {
  const summary = job.result_summary.trim()
  const path = job.source_path.trim() || job.source_ref.trim()
  if (path) return path
  if (summary) return summary
  return job.input_type || "摄入任务"
}

export function formatActivityDateLabel(isoDate: string): string {
  const parts = isoDate.split("-")
  if (parts.length !== 3) return isoDate
  return `${Number(parts[1])}/${Number(parts[2])}`
}

export function nonZeroPageTypes(pageTypes: Record<string, number> | undefined): Array<[string, number]> {
  if (!pageTypes) return []
  return Object.entries(pageTypes)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
}

export interface DashboardSpaceAlert {
  key: "running" | "pending" | "failed" | "overdue"
  label: string
  tone: "primary" | "warning" | "danger"
}

export function resolveDashboardSpaces(
  apiSpaces: DashboardSpaceOverview[] | undefined,
  visibleSpaces: SpaceSummary[],
): DashboardSpaceOverview[] {
  if (apiSpaces && apiSpaces.length > 0) return apiSpaces
  return visibleSpaces.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    kind: s.kind,
    role: s.role,
    wiki_active: 0,
    archive_files: 0,
    recent_created_pages: 0,
    recent_updated_pages: 0,
    jobs_running: 0,
    jobs_failed: 0,
    reviews_pending: 0,
    review_overdue: 0,
    last_updated: "",
  }))
}

export function dashboardSpaceRecentLabel(
  space: Pick<DashboardSpaceOverview, "recent_created_pages" | "recent_updated_pages">,
  windowDays: number,
): string {
  const parts: string[] = []
  if (space.recent_created_pages > 0) parts.push(`+${space.recent_created_pages} 新建`)
  if (space.recent_updated_pages > 0) parts.push(`${space.recent_updated_pages} 更新`)
  if (parts.length === 0) return ""
  return `近 ${windowDays} 天 ${parts.join(" · ")}`
}

export function dashboardSpaceAlerts(
  space: Pick<DashboardSpaceOverview, "jobs_running" | "reviews_pending" | "jobs_failed" | "review_overdue">,
): DashboardSpaceAlert[] {
  const out: DashboardSpaceAlert[] = []
  if (space.jobs_running > 0) {
    out.push({ key: "running", label: `摄入中 ${space.jobs_running}`, tone: "primary" })
  }
  if (space.reviews_pending > 0) {
    out.push({ key: "pending", label: `待评审 ${space.reviews_pending}`, tone: "warning" })
  }
  if (space.jobs_failed > 0) {
    out.push({ key: "failed", label: `失败 ${space.jobs_failed}`, tone: "danger" })
  }
  if (space.review_overdue > 0) {
    out.push({ key: "overdue", label: `逾期 ${space.review_overdue}`, tone: "warning" })
  }
  return out
}

export type HeatmapLevel = 0 | 1 | 2 | 3 | 4

export interface HeatmapCell {
  date: string
  created: number
  updated: number
  total: number
  level: HeatmapLevel
  weekday: number
}

export function heatmapIntensityLevel(total: number, maxTotal: number): HeatmapLevel {
  if (total <= 0) return 0
  if (maxTotal <= 1) return 2
  const ratio = total / maxTotal
  if (ratio <= 0.25) return 1
  if (ratio <= 0.5) return 2
  if (ratio <= 0.78) return 3
  return 4
}

/** Group chronologically ordered daily points into Sunday-first 7-row week columns for a GitHub-style heatmap. */
export function buildHeatmapWeeks(points: readonly DashboardHeatmapPoint[]): Array<Array<HeatmapCell | null>> {
  if (points.length === 0) return []
  const maxTotal = Math.max(0, ...points.map((p) => p.total))
  const weeks: Array<Array<HeatmapCell | null>> = []
  let currentWeek: Array<HeatmapCell | null> = Array.from({ length: 7 }, () => null)

  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i]!
    const parsed = new Date(`${pt.date}T00:00:00Z`)
    const weekday = Number.isNaN(parsed.getTime()) ? i % 7 : parsed.getUTCDay()
    if (i > 0 && weekday === 0) {
      weeks.push(currentWeek)
      currentWeek = Array.from({ length: 7 }, () => null)
    }
    currentWeek[weekday] = {
      date: pt.date,
      created: pt.created,
      updated: pt.updated,
      total: pt.total,
      level: heatmapIntensityLevel(pt.total, maxTotal),
      weekday,
    }
  }
  weeks.push(currentWeek)
  return weeks
}

export interface DashboardHealthIndicator {
  key: "verified" | "orphan" | "overdue" | "dirty" | "untracked"
  label: string
  valueText: string
  to: string
  tone: "ok" | "warning" | "danger" | "neutral"
}

export function buildHealthIndicators(health: DashboardHealthSummary | undefined): DashboardHealthIndicator[] {
  if (!health) return []
  const pct = Math.round(Math.max(0, Math.min(1, health.verified_ratio)) * 100)
  return [
    {
      key: "verified",
      label: "已验证率",
      valueText: `${pct}%`,
      to: "/lint",
      tone: pct >= 70 ? "ok" : pct >= 40 ? "warning" : "neutral",
    },
    {
      key: "orphan",
      label: "孤立页",
      valueText: `${health.orphan_count}`,
      to: "/wiki/graph?orphans=1",
      tone: health.orphan_count === 0 ? "ok" : "warning",
    },
    {
      key: "overdue",
      label: "逾期复审",
      valueText: `${health.overdue_count}`,
      to: "/lint?code=review_overdue",
      tone: health.overdue_count === 0 ? "ok" : "danger",
    },
    {
      key: "dirty",
      label: "待同步档案",
      valueText: `${health.dirty_archive_count}`,
      to: "/archives",
      tone: health.dirty_archive_count === 0 ? "ok" : "warning",
    },
    {
      key: "untracked",
      label: "未纳管档案",
      valueText: `${health.untracked_archive_count}`,
      to: "/archives",
      tone: health.untracked_archive_count === 0 ? "ok" : "neutral",
    },
  ]
}

export type DashboardOpsTab = "jobs" | "reviews" | "archives" | "overdue"

export function resolveDefaultOpsTab(reviewsPending: number): DashboardOpsTab {
  return reviewsPending > 0 ? "reviews" : "jobs"
}

export function resolveOpsTabAction(tab: DashboardOpsTab): { label: string; to: string } {
  switch (tab) {
    case "jobs":
      return { label: "查看任务", to: "/jobs" }
    case "reviews":
      return { label: "查看评审", to: "/reviews" }
    case "archives":
      return { label: "查看档案", to: "/archives" }
    case "overdue":
      return { label: "查看逾期", to: "/lint?code=review_overdue" }
  }
}

export interface DashboardAttentionItem {
  key: "reviews" | "failed_jobs" | "overdue" | "dirty_archives"
  label: string
  count: number
  to: string
  tone: "warning" | "danger" | "primary"
}

export function buildDashboardAttentionItems(
  summary: Pick<DashboardSummary, "reviews_pending" | "jobs_failed" | "review_overdue"> | undefined,
  health: Pick<DashboardHealthSummary, "overdue_count" | "dirty_archive_count"> | undefined,
): DashboardAttentionItem[] {
  if (!summary) return []
  const items: DashboardAttentionItem[] = []
  if (summary.reviews_pending > 0) {
    items.push({
      key: "reviews",
      label: `待评审 ${summary.reviews_pending} 项`,
      count: summary.reviews_pending,
      to: "/reviews",
      tone: "warning",
    })
  }
  if (summary.jobs_failed > 0) {
    items.push({
      key: "failed_jobs",
      label: `失败任务 ${summary.jobs_failed} 项`,
      count: summary.jobs_failed,
      to: "/jobs?status=failed",
      tone: "danger",
    })
  }
  const overdue = Math.max(summary.review_overdue, health?.overdue_count ?? 0)
  if (overdue > 0) {
    items.push({
      key: "overdue",
      label: `逾期复核 ${overdue} 页`,
      count: overdue,
      to: "/lint?code=review_overdue",
      tone: "warning",
    })
  }
  const dirtyArchives = health?.dirty_archive_count ?? 0
  if (dirtyArchives > 0) {
    items.push({
      key: "dirty_archives",
      label: `待同步档案 ${dirtyArchives} 份`,
      count: dirtyArchives,
      to: "/archives",
      tone: "primary",
    })
  }
  return items
}

/** Toggle dashboard space card selection: clicking the active card clears back to null (all spaces). */
export function toggleDashboardSpaceSelection(current: string | null, clickedSpaceId: string): string | null {
  const next = clickedSpaceId.trim()
  if (!next) return null
  return current === next ? null : next
}

/** Resolve target space id for dashboard links, preferring item's own space_id over the selected space. */
export function resolveDashboardItemSpaceId(
  itemSpaceId: string | undefined,
  selectedSpaceId: string | null,
): string | undefined {
  const cleanItem = (itemSpaceId ?? "").trim()
  if (cleanItem) return cleanItem
  const cleanSelected = (selectedSpaceId ?? "").trim()
  return cleanSelected || undefined
}

/** Resolve folder display names for a specific space when available, falling back to flat folder_names. */
export function resolveDashboardFolderNames(
  data:
    | {
        folder_names?: Record<string, string>
        folder_names_by_space?: Record<string, Record<string, string>>
      }
    | undefined,
  spaceId: string | undefined,
): Record<string, string> | undefined {
  const cleanSpace = (spaceId ?? "").trim()
  if (cleanSpace && data?.folder_names_by_space && cleanSpace in data.folder_names_by_space) {
    return data.folder_names_by_space[cleanSpace]
  }
  return data?.folder_names
}
