import type { IngestReview } from "@/types"

export type ReviewFilter = "pending" | "active" | "done" | "closed" | "all"

export interface ReviewFilterCounts {
  all: number
  pending: number
  active: number
  done: number
  closed: number
}

export type ReviewPlanChangeAction = "create" | "update" | "delete" | "move" | "other"

export interface ParsedReviewPlanChange {
  path: string
  action: ReviewPlanChangeAction
  rawAction: string
  summary: string
  title?: string
  pageType?: string
}

export interface ParsedProposedFolder {
  path: string
  displayName: string
  description: string
}

export interface ParsedReviewPlan {
  summary: string
  changes: ParsedReviewPlanChange[]
  proposedFolders: ParsedProposedFolder[]
  counts: Record<ReviewPlanChangeAction, number>
}

export interface BatchReviewResult {
  succeeded: string[]
  failed: Array<{ id: string; error: string }>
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

export function normalizeReviewPlanAction(raw: string | undefined): ReviewPlanChangeAction {
  const normalized = (raw ?? "").trim().toLowerCase()
  if (normalized === "create" || normalized === "add" || normalized === "new" || normalized === "created") {
    return "create"
  }
  if (
    normalized === "update"
    || normalized === "modify"
    || normalized === "edit"
    || normalized === "append"
    || normalized === "merge"
    || normalized === "updated"
  ) {
    return "update"
  }
  if (normalized === "delete" || normalized === "remove" || normalized === "archive" || normalized === "deleted") {
    return "delete"
  }
  if (normalized === "move" || normalized === "rename" || normalized === "relocate") {
    return "move"
  }
  return "other"
}

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export function parseReviewPlanJson(planJson: string | null | undefined): ParsedReviewPlan | null {
  const raw = (planJson ?? "").trim()
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>

  const summary = asTrimmedString(record.summary)
  const rawList = Array.isArray(record.changes)
    ? record.changes
    : Array.isArray(record.pages)
      ? record.pages
      : []

  const counts: Record<ReviewPlanChangeAction, number> = {
    create: 0,
    update: 0,
    delete: 0,
    move: 0,
    other: 0,
  }

  const changes: ParsedReviewPlanChange[] = []
  for (const item of rawList) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const obj = item as Record<string, unknown>
    const path = asTrimmedString(obj.path) || asTrimmedString(obj.target_path) || asTrimmedString(obj.to_path)
    if (!path) continue
    const rawAction = asTrimmedString(obj.action) || asTrimmedString(obj.operation) || "update"
    const action = normalizeReviewPlanAction(rawAction)
    counts[action] += 1
    const title = asTrimmedString(obj.title)
    const pageType = asTrimmedString(obj.type) || asTrimmedString(obj.page_type)
    const rationale =
      asTrimmedString(obj.rationale)
      || asTrimmedString(obj.reuse_reason)
      || asTrimmedString(obj.summary)
      || asTrimmedString(obj.reason)
      || asTrimmedString(obj.description)
      || (title ? (pageType ? `${pageType}: ${title}` : title) : "")
    changes.push({
      path,
      action,
      rawAction,
      summary: rationale,
      ...(title ? { title } : {}),
      ...(pageType ? { pageType } : {}),
    })
  }

  const proposedFolders: ParsedProposedFolder[] = []
  if (Array.isArray(record.proposed_folders)) {
    for (const folder of record.proposed_folders) {
      if (!folder || typeof folder !== "object" || Array.isArray(folder)) continue
      const obj = folder as Record<string, unknown>
      const path = asTrimmedString(obj.path)
      if (!path) continue
      proposedFolders.push({
        path,
        displayName: asTrimmedString(obj.display_name),
        description: asTrimmedString(obj.description),
      })
    }
  }

  if (!summary && changes.length === 0 && proposedFolders.length === 0) return null
  return { summary, changes, proposedFolders, counts }
}

export async function runBatchReviewAction(
  ids: readonly string[],
  actionFn: (id: string) => Promise<unknown>,
): Promise<BatchReviewResult> {
  const succeeded: string[] = []
  const failed: Array<{ id: string; error: string }> = []
  for (const id of ids) {
    try {
      await actionFn(id)
      succeeded.push(id)
    } catch (error) {
      failed.push({
        id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { succeeded, failed }
}
