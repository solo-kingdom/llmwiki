import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import { createApiContext } from "./context.js";
import { ingestJobsApi } from "./ingest_jobs.js";

describe("ingestJobsApi archive sovereignty", () => {
  it("does not delete unlinked archive file when cancelling an ingest job", async () => {
    const deleteArchiveFile = vi.fn(async () => null);
    const db = {
      getIngestJob: vi.fn(async () => ({
        id: "job-1",
        input_type: "upload",
        source_path: "docs/note.md",
        source_ref: "archive:docs/note.md",
        archive_file_id: "arch-1",
        status: "queued",
        retries: 0,
        max_retries: 3,
        error: "",
        error_code: "",
        error_message: "",
        missing_dependency: "",
        remediation: "",
        result_summary: "",
        created_at: "",
        updated_at: "",
      })),
      cancelIngestJob: vi.fn(async () => true),
      listArchiveFileDocuments: vi.fn(async () => []),
      getArchiveFile: vi.fn(async () => ({
        id: "arch-1",
        folder_path: "docs",
        filename: "note.md",
        relative_path: "docs/note.md",
        ingest_job_id: "job-1",
      })),
      deleteArchiveFile,
      insertActivityLog: vi.fn(async () => undefined),
    } as unknown as Store;

    const api = ingestJobsApi(
      createApiContext({
        db,
        workspace: "/tmp/unused",
        lockMgr: null,
        publicWikiEnabled: false,
        harnessMgr: null,
        flagToken: "",
      }),
    );

    const app = new Hono();
    app.post("/api/v1/ingest/jobs/:id/cancel", api.cancelIngestJob);

    const res = await app.request("/api/v1/ingest/jobs/job-1/cancel", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "cancelled" });
    expect(deleteArchiveFile).not.toHaveBeenCalled();
  });
});
