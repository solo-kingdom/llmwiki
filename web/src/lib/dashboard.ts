import { formatFolderPathLabel, resolveUiLang } from "@/lib/folder-labels"
import { statusEntry } from "@/lib/vocab"
import type { DashboardChangeItem, DashboardJobItem, DashboardPageItem } from "@/types"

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
