import { describe, expect, it } from "vitest"
import { resolveArchiveSyncDot, syncStatusLabel } from "./archive-sync"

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
})
