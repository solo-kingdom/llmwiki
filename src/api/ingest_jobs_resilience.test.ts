import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import { emptyIngestJobStatusCounts, parseJobStatusFilter } from "../store/job_list.js";
import type { ArchiveFile, IngestJob } from "../store/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeJob(overrides: Partial<IngestJob> = {}): IngestJob {
  return {
    id: "job-1",
    parent_job_id: "",
    input_type: "text",
    source_path: "experience/demo.md",
    source_ref: "api",
    status: "failed",
    retries: 1,
    max_retries: 3,
    error: "boom",
    error_code: "pipeline_error",
    error_message: "boom",
    missing_dependency: "",
    remediation: "",
    result_summary: "",
    runner_id: "",
    heartbeat_at: "",
    archive_file_id: "af-1",
    created_at: "2026-12-06T00:00:00Z",
    updated_at: "2026-12-06T00:00:00Z",
    ...overrides,
  };
}

function makeTestApp(dbOverrides: Record<string, unknown>) {
  const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-resilience-test-"));
  tempDirs.push(workspace);
  const db = {
    getConfig: vi.fn(async () => ""),
    getAllConfig: vi.fn(async () => ({})),
    createArchiveFolder: vi.fn(async () => undefined),
    ensureArchiveFolderPath: vi.fn(async () => ({ id: "folder-1", path: "experience" })),
    getArchiveFileByRelativePath: vi.fn(async () => null),
    findArchiveFileBySha256: vi.fn(async () => null),
    createArchiveFile: vi.fn(async (file: ArchiveFile) => ({ ...file, id: "af-1" })),
    createIngestJob: vi.fn(async (job: IngestJob) => {
      job.id = "job-new";
    }),
    setArchiveFileIngestJobId: vi.fn(async () => undefined),
    listRuleFiles: vi.fn(async () => []),
    insertIngestJobEvent: vi.fn(async () => undefined),
    createActivity: vi.fn(async () => undefined),
    insertActivity: vi.fn(async () => undefined),
    ...dbOverrides,
  } as unknown as Store;

  return {
    db,
    app: createApp({
      db,
      token: "",
      publicWiki: true,
      noMcp: true,
      mcpAllowWrite: false,
      workspace,
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    }),
  };
}

describe("ingest job resilience & cleanup", () => {
  it("accepts superseded and dismissed in status filters and empty counts", () => {
    expect(parseJobStatusFilter("failed,superseded,dismissed")).toEqual([
      "failed",
      "superseded",
      "dismissed",
    ]);
    const counts = emptyIngestJobStatusCounts();
    expect(counts.superseded).toBe(0);
    expect(counts.dismissed).toBe(0);
  });

  it("deduplicates concurrent text ingest submissions for the same active source", async () => {
    const activeJob = makeJob({ id: "job-active", status: "running" });
    const createIngestJob = vi.fn(async () => undefined);
    const { app } = makeTestApp({
      findActiveIngestJobBySource: vi.fn(async () => activeJob),
      createIngestJob,
    });

    const res = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "demo",
        filename: "demo.md",
        content: "# demo\nbody",
        archive_folder: "experience",
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { job: IngestJob; deduplicated?: boolean };
    expect(body.deduplicated).toBe(true);
    expect(body.job.id).toBe("job-active");
    expect(createIngestJob).not.toHaveBeenCalled();
  });

  it("returns 409 when retrying a job that reached max_retries unless force=true", async () => {
    const retryIngestJob = vi.fn(async (_id: string, opts?: { force?: boolean }) => {
      if (!opts?.force) {
        throw new Error("job has reached max_retries (3/3)");
      }
      return makeJob({ status: "queued", retries: 4 });
    });
    const { app } = makeTestApp({ retryIngestJob });

    const blocked = await app.request("/api/v1/ingest/jobs/job-1/retry", { method: "POST" });
    expect(blocked.status).toBe(409);

    const forced = await app.request("/api/v1/ingest/jobs/job-1/retry?force=true", { method: "POST" });
    expect(forced.status).toBe(200);
    expect(retryIngestJob).toHaveBeenLastCalledWith("job-1", { force: true });
  });

  it("dismisses a failed job via single endpoint and rejects non-failed jobs with 409", async () => {
    let current = makeJob({ id: "job-1", status: "failed" });
    const { app } = makeTestApp({
      getIngestJob: vi.fn(async () => current),
      dismissIngestJobs: vi.fn(async (opts: { status?: string; reason?: string }) => {
        current = { ...current, status: opts.status ?? "dismissed", result_summary: opts.reason ?? "dismissed" };
        return ["job-1"];
      }),
    });

    const okRes = await app.request("/api/v1/ingest/jobs/job-1/dismiss", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "superseded", reason: "manually patched" }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { status: string; job: IngestJob };
    expect(okBody.status).toBe("superseded");
    expect(okBody.job.status).toBe("superseded");

    const conflictRes = await app.request("/api/v1/ingest/jobs/job-1/dismiss", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "dismissed" }),
    });
    expect(conflictRes.status).toBe(409);
  });

  it("supports batch dismiss for failed jobs and validates filter presence", async () => {
    const dismissIngestJobs = vi.fn(async () => ["job-1", "job-2"]);
    const { app } = makeTestApp({ dismissIngestJobs });

    const badRes = await app.request("/api/v1/ingest/jobs/dismiss", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(badRes.status).toBe(400);

    const okRes = await app.request("/api/v1/ingest/jobs/dismiss", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ all_failed: true, status: "dismissed", reason: "historical cleanup" }),
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { updated: number; job_ids: string[] };
    expect(body).toEqual({ updated: 2, job_ids: ["job-1", "job-2"] });
  });
});
