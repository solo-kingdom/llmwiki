import { describe, expect, it } from "vitest"
import {
  resolveArchiveDropFolder,
  resolveArchiveSyncBanner,
  resolveArchiveSyncDot,
  resolveWikiStaleArchiveSources,
  syncStatusLabel,
} from "./archive-sync"

describe("archive sync status helpers", () => {
  it("maps every ArchiveSyncStatus to the expected label", () => {
    expect(syncStatusLabel("synced")).toBe("已同步")
    expect(syncStatusLabel("pending")).toBe("待同步")
    expect(syncStatusLabel("review_pending")).toBe("待审阅")
    expect(syncStatusLabel("dirty")).toBe("待更新")
    expect(syncStatusLabel("failed")).toBe("同步失败")
    expect(syncStatusLabel("ignored")).toBe("已忽略")
    expect(syncStatusLabel("untracked")).toBe("未跟踪")
    expect(syncStatusLabel(undefined)).toBe("未跟踪")
  })

  it("maps sync status to corner dot tone and label", () => {
    expect(resolveArchiveSyncDot("synced")).toEqual({ tone: "success", label: "已同步" })
    expect(resolveArchiveSyncDot("pending")).toEqual({ tone: "warning", label: "待同步" })
    expect(resolveArchiveSyncDot("review_pending")).toEqual({ tone: "warning", label: "待审阅" })
    expect(resolveArchiveSyncDot("dirty")).toEqual({ tone: "warning", label: "待更新" })
    expect(resolveArchiveSyncDot("failed")).toEqual({ tone: "destructive", label: "同步失败" })
    expect(resolveArchiveSyncDot("untracked")).toBeNull()
    expect(resolveArchiveSyncDot("ignored")).toBeNull()
    expect(resolveArchiveSyncDot(undefined)).toBeNull()
  })

  it("resolves archive sync status banners for dirty, untracked, pending, review_pending, failed, and synced", () => {
    expect(resolveArchiveSyncBanner("dirty")).toMatchObject({
      tone: "warning",
      showSyncAction: true,
      showReviewAction: false,
    })
    expect(resolveArchiveSyncBanner("untracked")).toMatchObject({
      tone: "info",
      showSyncAction: true,
    })
    expect(resolveArchiveSyncBanner("pending")).toMatchObject({
      tone: "warning",
      showSyncAction: false,
    })
    expect(resolveArchiveSyncBanner("review_pending", true)).toMatchObject({
      tone: "warning",
      showSyncAction: false,
      showReviewAction: true,
    })
    expect(resolveArchiveSyncBanner("failed")).toMatchObject({
      tone: "destructive",
      showSyncAction: true,
    })
    expect(resolveArchiveSyncBanner("synced")).toBeNull()
    expect(resolveArchiveSyncBanner("ignored")).toBeNull()
  })

  it("resolves drag-and-drop upload folder to the active file's folder instead of root", () => {
    const files = [
      { id: "f1", folder_path: "engineering/search" },
      { id: "f2", folder_path: "" },
    ]
    expect(resolveArchiveDropFolder("f1", files, "")).toBe("engineering/search")
    expect(resolveArchiveDropFolder("f2", files, "other")).toBe("")
    expect(resolveArchiveDropFolder(undefined, files, "products/llmwiki")).toBe("products/llmwiki")
  })

  it("detects stale wiki documents and dirty archive sources", () => {
    expect(
      resolveWikiStaleArchiveSources({
        stale_since: "",
        archive_sources: [{ sync_status: "synced" }],
      }).shouldWarn,
    ).toBe(false)

    const dirtyRes = resolveWikiStaleArchiveSources({
      stale_since: "",
      archive_sources: [{ sync_status: "dirty" }, { sync_status: "synced" }],
    })
    expect(dirtyRes.shouldWarn).toBe(true)
    expect(dirtyRes.dirtySources).toHaveLength(1)

    const staleRes = resolveWikiStaleArchiveSources({
      stale_since: "2026-12-01 00:00:00",
      archive_sources: [],
    })
    expect(staleRes.shouldWarn).toBe(true)
    expect(staleRes.isStale).toBe(true)
  })
})
