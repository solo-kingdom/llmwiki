import type { IngestReview } from "@/types"

export type ReviewFilter = "pending" | "active" | "done" | "closed" | "all"

export interface ReviewFilterCounts {
  all: number
  pending: number
  active: number
  done: number
  closed: number
}

export function isPendingReview(review: Pick<IngestReview, "status">): boolean {
  return review.status === "ready_for_review"
}

export function isActiveReview(review: Pick<IngestReview, "status">): boolean {
  return review.status === "planning" || review.status === "revising" || review.status === "applying"
}

export function isDoneReview(review: Pick<IngestReview, "status">): boolean {
  return review.status === "approved" || review.status === "succeeded"
}

export function isClosedReview(review: Pick<IngestReview, "status">): boolean {
  return review.status === "failed" || review.status === "cancelled"
}

export function matchesReviewFilter(review: Pick<IngestReview, "status">, filter: ReviewFilter): boolean {
  switch (filter) {
    case "pending":
      return isPendingReview(review)
    case "active":
      return isActiveReview(review)
    case "done":
      return isDoneReview(review)
    case "closed":
      return isClosedReview(review)
    case "all":
      return true
  }
}

export function countReviewsByFilter(reviews: readonly Pick<IngestReview, "status">[]): ReviewFilterCounts {
  const counts: ReviewFilterCounts = {
    all: reviews.length,
    pending: 0,
    active: 0,
    done: 0,
    closed: 0,
  }
  for (const review of reviews) {
    if (isPendingReview(review)) counts.pending += 1
    else if (isActiveReview(review)) counts.active += 1
    else if (isDoneReview(review)) counts.done += 1
    else if (isClosedReview(review)) counts.closed += 1
  }
  return counts
}

export function parseReviewFilterParam(raw: string | null | undefined): ReviewFilter | null {
  const normalized = (raw ?? "").trim().toLowerCase()
  if (normalized === "pending" || normalized === "ready_for_review") return "pending"
  if (normalized === "active" || normalized === "planning" || normalized === "revising" || normalized === "applying") {
    return "active"
  }
  if (normalized === "done" || normalized === "approved" || normalized === "succeeded") return "done"
  if (normalized === "closed" || normalized === "failed" || normalized === "cancelled" || normalized === "canceled") {
    return "closed"
  }
  if (normalized === "all") return "all"
  return null
}

export function resolveInitialReviewFilter(
  rawStatus: string | null | undefined,
  targetReviewId: string | null | undefined,
): ReviewFilter {
  const parsed = parseReviewFilterParam(rawStatus)
  if (parsed !== null) return parsed
  if ((targetReviewId ?? "").trim() !== "") return "all"
  return "pending"
}

export function reviewDisplayTitle(review: Pick<IngestReview, "archive_source_path" | "id">): string {
  const path = review.archive_source_path.trim()
  return path !== "" ? path : review.id
}

export function filterReviews(
  reviews: readonly IngestReview[],
  filter: ReviewFilter,
  query: string,
): IngestReview[] {
  const needle = query.trim().toLowerCase()
  const filtered = reviews.filter((review) => {
    if (!matchesReviewFilter(review, filter)) return false
    if (!needle) return true
    return (
      review.archive_source_path.toLowerCase().includes(needle)
      || review.id.toLowerCase().includes(needle)
      || (review.trigger_reason ?? "").toLowerCase().includes(needle)
      || review.session_id.toLowerCase().includes(needle)
    )
  })
  if (filter !== "all") return filtered
  return [...filtered].sort((left, right) => {
    const leftPending = isPendingReview(left) ? 0 : 1
    const rightPending = isPendingReview(right) ? 0 : 1
    if (leftPending !== rightPending) return leftPending - rightPending
    return right.updated_at.localeCompare(left.updated_at)
  })
}
