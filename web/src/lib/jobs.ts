export type JobStatusFilter =
  | ""
  | "queued,running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "superseded,dismissed"

export const TERMINAL_JOB_STATUSES = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "dismissed",
  "superseded",
])

export function isActiveJobStatus(status: string | null | undefined): boolean {
  const normalized = (status ?? "").trim().toLowerCase()
  return normalized === "queued" || normalized === "running"
}

export function isTerminalJobStatus(status: string | null | undefined): boolean {
  return TERMINAL_JOB_STATUSES.has((status ?? "").trim().toLowerCase())
}

export function jobDetailQueryKey(spaceId: string, jobId: string) {
  return ["ingest-job", spaceId, jobId] as const
}

export function jobEventsQueryKey(spaceId: string, jobId: string) {
  return ["ingest-job-events", spaceId, jobId] as const
}

export function jobDetailRefetchInterval(
  status: string | null | undefined,
  intervalMs = 2000,
): number | false {
  return isActiveJobStatus(status) ? intervalMs : false
}

export function shouldFetchFinalJobEvents(
  previousStatus: string | null | undefined,
  currentStatus: string | null | undefined,
): boolean {
  return isActiveJobStatus(previousStatus) && isTerminalJobStatus(currentStatus)
}

export function parseJobStatusParam(raw: string | null | undefined): JobStatusFilter {
  const normalized = (raw ?? "").trim().toLowerCase()
  if (!normalized || normalized === "all") return ""
  if (normalized === "queued,running" || normalized === "running" || normalized === "queued" || normalized === "active") {
    return "queued,running"
  }
  if (normalized === "succeeded" || normalized === "done") return "succeeded"
  if (normalized === "failed" || normalized === "error") return "failed"
  if (normalized === "cancelled" || normalized === "canceled") return "cancelled"
  if (
    normalized === "superseded,dismissed"
    || normalized === "dismissed"
    || normalized === "superseded"
    || normalized === "settled"
  ) {
    return "superseded,dismissed"
  }
  return ""
}
