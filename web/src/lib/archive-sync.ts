import type { ArchiveSyncStatus } from "@/types"

export type ArchiveSyncDotTone = "success" | "warning" | "destructive"

export type ArchiveSyncDot = {
  tone: ArchiveSyncDotTone
  label: string
}

export function syncStatusLabel(status?: ArchiveSyncStatus): string {
  switch (status) {
    case "pending":
      return "待同步"
    case "review_pending":
      return "待审阅"
    case "synced":
      return "已同步"
    case "dirty":
      return "待更新"
    case "failed":
      return "同步失败"
    case "ignored":
      return "已忽略"
    default:
      return "未跟踪"
  }
}

export function resolveArchiveSyncDot(status?: ArchiveSyncStatus): ArchiveSyncDot | null {
  switch (status) {
    case "synced":
      return { tone: "success", label: syncStatusLabel(status) }
    case "pending":
    case "review_pending":
    case "dirty":
      return { tone: "warning", label: syncStatusLabel(status) }
    case "failed":
      return { tone: "destructive", label: syncStatusLabel(status) }
    default:
      return null
  }
}

export interface ArchiveSyncBannerSpec {
  tone: "warning" | "info" | "destructive"
  badge: string
  message: string
  showSyncAction: boolean
  showReviewAction: boolean
}

/** Determine whether the archive reader should display a top sync status banner. */
export function resolveArchiveSyncBanner(
  status?: ArchiveSyncStatus,
  hasReviewId = false,
): ArchiveSyncBannerSpec | null {
  switch (status ?? "untracked") {
    case "dirty":
      return {
        tone: "warning",
        badge: "待更新",
        message: "档案已修改，待同步到 Wiki（触发增量更新以保持知识页同步）。",
        showSyncAction: true,
        showReviewAction: false,
      }
    case "untracked":
      return {
        tone: "info",
        badge: "未同步",
        message: "尚未同步到 Wiki，可手动触发同步以提炼知识页。",
        showSyncAction: true,
        showReviewAction: false,
      }
    case "pending":
      return {
        tone: "warning",
        badge: "待同步",
        message: "已加入同步队列，后台正在处理 Wiki 提炼与更新。",
        showSyncAction: false,
        showReviewAction: false,
      }
    case "review_pending":
      return {
        tone: "warning",
        badge: "待审阅",
        message: "同步变更计划已生成，等待审阅批准后应用到 Wiki。",
        showSyncAction: false,
        showReviewAction: hasReviewId,
      }
    case "failed":
      return {
        tone: "destructive",
        badge: "同步失败",
        message: "上次同步到 Wiki 失败，检查任务日志后可一键重新同步。",
        showSyncAction: true,
        showReviewAction: false,
      }
    default:
      return null
  }
}

/**
 * Resolve the target archive folder for a drag-and-drop upload:
 * when viewing an archive file, default to that file's parent folder instead of root.
 */
export function resolveArchiveDropFolder(
  activeFileId: string | undefined,
  files: ReadonlyArray<{ id: string; folder_path: string }>,
  currentFolderPath: string,
): string {
  if (activeFileId) {
    const current = files.find((f) => f.id === activeFileId)
    if (current) return current.folder_path
  }
  return currentFolderPath
}

/** Determine whether a Wiki document is stale or linked to dirty archive sources. */
export function resolveWikiStaleArchiveSources<T extends { sync_status?: ArchiveSyncStatus }>(doc: {
  stale_since?: string
  archive_sources?: readonly T[]
}): { isStale: boolean; dirtySources: T[]; shouldWarn: boolean } {
  const isStale = Boolean(doc.stale_since?.trim())
  const dirtySources = (doc.archive_sources ?? []).filter((src) => src.sync_status === "dirty")
  return {
    isStale,
    dirtySources,
    shouldWarn: isStale || dirtySources.length > 0,
  }
}
