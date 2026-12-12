export type JobStatusFilter =
  | ""
  | "queued,running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "superseded,dismissed"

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
