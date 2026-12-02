import { formatFolderPathLabel, resolveUiLang } from "@/lib/folder-labels"
import { statusEntry } from "@/lib/vocab"
import type {
  DashboardChangeItem,
  DashboardJobItem,
  DashboardPageItem,
  DashboardSpaceOverview,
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
