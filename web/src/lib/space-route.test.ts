import { describe, expect, it } from "vitest"
import { isSpaceIsolatedRoute, resolveSpaceSwitchTarget } from "./space-route"

describe("resolveSpaceSwitchTarget", () => {
  it("resets mirror item detail URLs (and item query params) back to /mirror", () => {
    expect(
      resolveSpaceSwitchTarget(
        "/mirror/item/00000000-0000-4000-8000-000000000001",
        "",
        { mirror_enabled: true },
      ),
    ).toBe("/mirror")

    expect(
      resolveSpaceSwitchTarget(
        "/mirror/item/00000000-0000-4000-8000-000000000001/",
        "?node=step-2",
        { mirror_enabled: true },
      ),
    ).toBe("/mirror")

    expect(
      resolveSpaceSwitchTarget(
        "/mirror/item/00000000-0000-4000-8000-000000000001",
        "",
        { mirror_enabled: false },
      ),
    ).toBe("/mirror")
  })

  it("keeps mirror category routes only when target space has mirror enabled", () => {
    expect(resolveSpaceSwitchTarget("/mirror/flows", "", { mirror_enabled: true })).toBeNull()
    expect(resolveSpaceSwitchTarget("/mirror/entities", "", { mirror_enabled: false })).toBe("/mirror")
    expect(resolveSpaceSwitchTarget("/mirror", "", { mirror_enabled: false })).toBeNull()
  })

  it("resets wiki document and folder routes while preserving /wiki and /wiki/graph", () => {
    expect(resolveSpaceSwitchTarget("/wiki/doc-123")).toBe("/wiki")
    expect(resolveSpaceSwitchTarget("/wiki/doc-123/")).toBe("/wiki")
    expect(resolveSpaceSwitchTarget("/wiki/folder/guides/getting-started")).toBe("/wiki")
    expect(resolveSpaceSwitchTarget("/wiki/folder")).toBe("/wiki")
    expect(resolveSpaceSwitchTarget("/wiki")).toBeNull()
    expect(resolveSpaceSwitchTarget("/wiki/graph")).toBeNull()
    expect(resolveSpaceSwitchTarget("/wiki/graph/")).toBeNull()
  })

  it("resets archive file and folder routes while preserving /archives", () => {
    expect(resolveSpaceSwitchTarget("/archives/file-123")).toBe("/archives")
    expect(resolveSpaceSwitchTarget("/archives/folder/inbox/2026")).toBe("/archives")
    expect(resolveSpaceSwitchTarget("/archives/folder")).toBe("/archives")
    expect(resolveSpaceSwitchTarget("/archives")).toBeNull()
  })

  it("resets chat session routes while preserving /chat", () => {
    expect(resolveSpaceSwitchTarget("/chat/sess-123")).toBe("/chat")
    expect(resolveSpaceSwitchTarget("/chat")).toBeNull()
  })

  it("strips space-scoped review IDs from /reviews and /timeline while preserving filters", () => {
    expect(resolveSpaceSwitchTarget("/reviews/rev-123")).toBe("/reviews")
    expect(resolveSpaceSwitchTarget("/reviews/rev-123", "?status=all&review=rev-123")).toBe("/reviews?status=all")
    expect(resolveSpaceSwitchTarget("/reviews", "?review=rev-123")).toBe("/reviews")
    expect(resolveSpaceSwitchTarget("/reviews", "?review=rev-123&status=pending")).toBe("/reviews?status=pending")
    expect(resolveSpaceSwitchTarget("/reviews", "?status=pending")).toBeNull()
    expect(resolveSpaceSwitchTarget("/reviews")).toBeNull()
    expect(resolveSpaceSwitchTarget("/timeline", "?review=rev-123")).toBe("/timeline")
    expect(resolveSpaceSwitchTarget("/timeline")).toBeNull()
  })

  it("strips stale space query param on /space/settings while keeping tab", () => {
    expect(resolveSpaceSwitchTarget("/space/settings", "?space=old&tab=policies")).toBe("/space/settings?tab=policies")
    expect(resolveSpaceSwitchTarget("/space/settings", "?tab=access")).toBeNull()
    expect(resolveSpaceSwitchTarget("/space/settings")).toBeNull()
  })

  it("keeps global and space-root overview routes unchanged", () => {
    expect(resolveSpaceSwitchTarget("/")).toBeNull()
    expect(resolveSpaceSwitchTarget("/jobs")).toBeNull()
    expect(resolveSpaceSwitchTarget("/logs")).toBeNull()
    expect(resolveSpaceSwitchTarget("/settings/models")).toBeNull()
    expect(resolveSpaceSwitchTarget("/settings/spaces")).toBeNull()
    expect(resolveSpaceSwitchTarget("/help/start", "?lang=zh")).toBeNull()
  })
})

describe("isSpaceIsolatedRoute", () => {
  it("marks space-scoped workspace pages for clean remount on space switch", () => {
    expect(isSpaceIsolatedRoute("/mirror")).toBe(true)
    expect(isSpaceIsolatedRoute("/mirror/item/123")).toBe(true)
    expect(isSpaceIsolatedRoute("/wiki")).toBe(true)
    expect(isSpaceIsolatedRoute("/wiki/graph")).toBe(true)
    expect(isSpaceIsolatedRoute("/wiki/doc-1")).toBe(true)
    expect(isSpaceIsolatedRoute("/archives")).toBe(true)
    expect(isSpaceIsolatedRoute("/archives/file-1")).toBe(true)
    expect(isSpaceIsolatedRoute("/chat")).toBe(true)
    expect(isSpaceIsolatedRoute("/chat/sess-1")).toBe(true)
    expect(isSpaceIsolatedRoute("/jobs")).toBe(true)
    expect(isSpaceIsolatedRoute("/reviews")).toBe(true)
    expect(isSpaceIsolatedRoute("/reviews/rev-1")).toBe(true)
    expect(isSpaceIsolatedRoute("/timeline")).toBe(true)
    expect(isSpaceIsolatedRoute("/logs")).toBe(true)
  })

  it("keeps dashboard, space settings, global settings, and help mounted", () => {
    expect(isSpaceIsolatedRoute("/")).toBe(false)
    expect(isSpaceIsolatedRoute("/space/settings")).toBe(false)
    expect(isSpaceIsolatedRoute("/settings/models")).toBe(false)
    expect(isSpaceIsolatedRoute("/settings/spaces")).toBe(false)
    expect(isSpaceIsolatedRoute("/help/start")).toBe(false)
  })
})
