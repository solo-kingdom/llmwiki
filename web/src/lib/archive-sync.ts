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
