import { describe, expect, it } from "vitest"
import type { IngestReview } from "@/types"
import {
  countReviewsByFilter,
  filterReviews,
  normalizeReviewPlanAction,
  parseReviewFilterParam,
  parseReviewPlanJson,
  resolveInitialReviewFilter,
  reviewDisplayTitle,
  runBatchReviewAction,
} from "./reviews"

function makeReview(overrides: Partial<IngestReview> & { id: string; status: IngestReview["status"] }): IngestReview {
  return {
    session_id: "sess-1",
    archive_source_path: `archives/${overrides.id}.md`,
    current_plan_version: 1,
    approved_plan_version: 0,
    created_at: "2026-12-06T08:00:00Z",
    updated_at: "2026-12-06T08:00:00Z",
    ...overrides,
  }
}

describe("reviews helpers", () => {
  const sample: IngestReview[] = [
    makeReview({ id: "rev-done", status: "succeeded", updated_at: "2026-12-06T09:00:00Z" }),
    makeReview({
      id: "rev-pending",
      status: "ready_for_review",
      archive_source_path: "inbox/design-doc.md",
      trigger_reason: "manual review required",
      updated_at: "2026-12-06T08:30:00Z",
    }),
    makeReview({ id: "rev-plan", status: "planning", updated_at: "2026-12-06T08:45:00Z" }),
    makeReview({ id: "rev-fail", status: "failed", updated_at: "2026-12-06T08:15:00Z" }),
    makeReview({ id: "rev-cancel", status: "cancelled", updated_at: "2026-12-06T08:10:00Z" }),
  ]

  it("counts reviews by filter bucket", () => {
    expect(countReviewsByFilter(sample)).toEqual({
      all: 5,
      pending: 1,
      active: 1,
      done: 1,
      closed: 2,
    })
  })

  it("filters pending reviews and supports keyword search", () => {
    expect(filterReviews(sample, "pending", "").map((r) => r.id)).toEqual(["rev-pending"])
    expect(filterReviews(sample, "all", "design-doc").map((r) => r.id)).toEqual(["rev-pending"])
    expect(filterReviews(sample, "all", "manual review").map((r) => r.id)).toEqual(["rev-pending"])
    expect(filterReviews(sample, "pending", "missing")).toEqual([])
  })

  it("pins pending reviews first when viewing all", () => {
    expect(filterReviews(sample, "all", "").map((r) => r.id)).toEqual([
      "rev-pending",
      "rev-done",
      "rev-plan",
      "rev-fail",
      "rev-cancel",
    ])
  })

  it("parses and resolves initial filter from URL params", () => {
    expect(parseReviewFilterParam("ready_for_review")).toBe("pending")
    expect(parseReviewFilterParam("pending")).toBe("pending")
    expect(parseReviewFilterParam("all")).toBe("all")
    expect(parseReviewFilterParam("unknown")).toBeNull()

    expect(resolveInitialReviewFilter(null, null)).toBe("pending")
    expect(resolveInitialReviewFilter(null, "rev-done")).toBe("all")
    expect(resolveInitialReviewFilter("pending", "rev-done")).toBe("pending")
  })

  it("falls back to id when archive_source_path is empty", () => {
    expect(reviewDisplayTitle({ archive_source_path: "  ", id: "rev-1" })).toBe("rev-1")
    expect(reviewDisplayTitle({ archive_source_path: "docs/a.md", id: "rev-1" })).toBe("docs/a.md")
  })

  it("normalizes review plan actions and parses structured plan_json payloads", () => {
    expect(normalizeReviewPlanAction("create")).toBe("create")
    expect(normalizeReviewPlanAction("ADD")).toBe("create")
    expect(normalizeReviewPlanAction("update")).toBe("update")
    expect(normalizeReviewPlanAction("modify")).toBe("update")
    expect(normalizeReviewPlanAction("delete")).toBe("delete")
    expect(normalizeReviewPlanAction("move")).toBe("move")
    expect(normalizeReviewPlanAction("custom")).toBe("other")

    expect(parseReviewPlanJson("")).toBeNull()
    expect(parseReviewPlanJson("{not-json")).toBeNull()
    expect(parseReviewPlanJson("{}")).toBeNull()

    const parsed = parseReviewPlanJson(
      JSON.stringify({
        summary: "整理网络与代理排障文档",
        changes: [
          { path: "wiki/net/dns.md", action: "create", rationale: "新建 DNS 排障页", type: "experience" },
          { path: "wiki/net/proxy.md", action: "update", rationale: "补充超时说明" },
          { path: "wiki/net/old.md", action: "delete", reason: "已合并到新页" },
        ],
        proposed_folders: [
          { path: "net/dns", display_name: "DNS 与解析", description: "域名解析排障与规则" },
        ],
      }),
    )
    expect(parsed).toEqual({
      summary: "整理网络与代理排障文档",
      changes: [
        { path: "wiki/net/dns.md", action: "create", rawAction: "create", summary: "新建 DNS 排障页", pageType: "experience" },
        { path: "wiki/net/proxy.md", action: "update", rawAction: "update", summary: "补充超时说明" },
        { path: "wiki/net/old.md", action: "delete", rawAction: "delete", summary: "已合并到新页" },
      ],
      proposedFolders: [
        { path: "net/dns", displayName: "DNS 与解析", description: "域名解析排障与规则" },
      ],
      counts: { create: 1, update: 1, delete: 1, move: 0, other: 0 },
    })

    // Also supports pages[] shape produced by AnalysisPagePlan
    const fromPages = parseReviewPlanJson(
      JSON.stringify({
        summary: "按页面规划",
        pages: [{ path: "wiki/db/pg.md", action: "create", type: "concept", title: "PG 索引" }],
      }),
    )
    expect(fromPages?.changes).toEqual([
      {
        path: "wiki/db/pg.md",
        action: "create",
        rawAction: "create",
        summary: "concept: PG 索引",
        title: "PG 索引",
        pageType: "concept",
      },
    ])
  })

  it("runs batch review actions and aggregates successes and failures", async () => {
    const result = await runBatchReviewAction(["rev-1", "rev-2", "rev-3"], async (id) => {
      if (id === "rev-2") throw new Error("conflict")
    })
    expect(result).toEqual({
      succeeded: ["rev-1", "rev-3"],
      failed: [{ id: "rev-2", error: "conflict" }],
    })
  })
})
