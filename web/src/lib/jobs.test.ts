import { describe, expect, it } from "vitest"
import { parseJobStatusParam } from "./jobs"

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
})
