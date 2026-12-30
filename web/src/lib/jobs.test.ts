import { describe, expect, it } from "vitest"
import {
  isActiveJobStatus,
  isTerminalJobStatus,
  jobDetailQueryKey,
  jobDetailRefetchInterval,
  jobEventsQueryKey,
  parseJobStatusParam,
  shouldFetchFinalJobEvents,
} from "./jobs"

describe("jobs helpers", () => {
  it("parses and normalizes URL status filters cleanly", () => {
    expect(parseJobStatusParam(null)).toBe("")
    expect(parseJobStatusParam("")).toBe("")
    expect(parseJobStatusParam("all")).toBe("")
    expect(parseJobStatusParam("failed")).toBe("failed")
    expect(parseJobStatusParam("FAILED")).toBe("failed")
    expect(parseJobStatusParam("running")).toBe("queued,running")
    expect(parseJobStatusParam("queued,running")).toBe("queued,running")
    expect(parseJobStatusParam("succeeded")).toBe("succeeded")
    expect(parseJobStatusParam("cancelled")).toBe("cancelled")
    expect(parseJobStatusParam("dismissed")).toBe("superseded,dismissed")
    expect(parseJobStatusParam("superseded,dismissed")).toBe("superseded,dismissed")
    expect(parseJobStatusParam("unknown")).toBe("")
  })

  it("distinguishes active vs all 5 terminal statuses and controls detail polling", () => {
    expect(isActiveJobStatus("queued")).toBe(true)
    expect(isActiveJobStatus("running")).toBe(true)
    expect(jobDetailRefetchInterval("queued")).toBe(2000)
    expect(jobDetailRefetchInterval("running")).toBe(2000)

    for (const terminal of ["succeeded", "failed", "cancelled", "dismissed", "superseded"]) {
      expect(isActiveJobStatus(terminal)).toBe(false)
      expect(isTerminalJobStatus(terminal)).toBe(true)
      expect(jobDetailRefetchInterval(terminal)).toBe(false)
      expect(shouldFetchFinalJobEvents("running", terminal)).toBe(true)
      expect(shouldFetchFinalJobEvents("queued", terminal)).toBe(true)
      expect(shouldFetchFinalJobEvents(undefined, terminal)).toBe(false)
      expect(shouldFetchFinalJobEvents(terminal, terminal)).toBe(false)
    }

    expect(shouldFetchFinalJobEvents("queued", "running")).toBe(false)
    expect(shouldFetchFinalJobEvents("running", "running")).toBe(false)
  })

  it("scopes job detail and events query keys strictly by spaceId and jobId", () => {
    expect(jobDetailQueryKey("default", "job-1")).toEqual(["ingest-job", "default", "job-1"])
    expect(jobDetailQueryKey("work", "job-1")).toEqual(["ingest-job", "work", "job-1"])
    expect(jobEventsQueryKey("default", "job-1")).toEqual(["ingest-job-events", "default", "job-1"])
    expect(jobEventsQueryKey("work", "job-1")).toEqual(["ingest-job-events", "work", "job-1"])
  })
})
