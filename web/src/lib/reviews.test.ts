import { describe, expect, it } from "vitest"
import type { IngestReview } from "@/types"
import {
  countReviewsByFilter,
  filterReviews,
  parseReviewFilterParam,
  resolveInitialReviewFilter,
  reviewDisplayTitle,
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
})
