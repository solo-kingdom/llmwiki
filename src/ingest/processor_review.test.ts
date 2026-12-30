import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { IngestJob, IngestReview } from "../store/types.js";
import type { Pipeline } from "./pipeline.js";
import { JobProcessor } from "./processor.js";

describe("JobProcessor review & archive alignment helpers", () => {
  it("auto-approves and queues review_apply for any legacy review_plan job without stopping at ready_for_review", async () => {
    const review: IngestReview = {
      id: "rev-legacy",
      session_id: "sess-1",
      archive_source_path: "ingest/sessions/2026-12/sess.md",
      archive_file_id: "arch-legacy",
      status: "planning",
      current_plan_version: 0,
      approved_plan_version: 0,
      created_at: "",
      updated_at: "",
      deep_organize: false,
    };
    const jobs: IngestJob[] = [];
    const db = {
      spaceId: "default",
      getConfig: vi.fn(async (key: string) =>
        key === "job_instance_id" ? "inst-1" : key === "job_model" ? "test-model" : "",
      ),
      getProviderInstance: vi.fn(async () => ({
        id: "inst-1",
        name: "test",
        catalog_id: "openai",
        api_format: "openai",
        api_key: "test-key",
        base_url: "http://127.0.0.1:9/v1",
        models: ["test-model"],
        created_at: "",
        updated_at: "",
      })),
      getProviderInfo: vi.fn(async () => null),
      getIngestSession: vi.fn(async () => null),
      getIngestReview: vi.fn(async () => ({ ...review })),
      getArchiveFile: vi.fn(async () => ({
        id: "arch-legacy",
        folder_path: "ingest/sessions/2026-12",
        filename: "sess.md",
        relative_path: "ingest/sessions/2026-12/sess.md",
        storage_backend: "db",
        size: 18,
      })),
      getArchiveFileInlineBytes: vi.fn(async () => Buffer.from("# Session\ncontent", "utf8")),
      listIngestReviewMessages: vi.fn(async () => []),
      listIngestJobEvents: vi.fn(async () => []),
      listFolders: vi.fn(async () => []),
      nextIngestReviewPlanVersion: vi.fn(async () => 1),
      createIngestReviewPlan: vi.fn(async () => undefined),
      setIngestReviewPlanVersion: vi.fn(async (_id: string, v: number) => {
        review.current_plan_version = v;
      }),
      setIngestReviewApprovedPlan: vi.fn(async (_id: string, v: number) => {
        review.approved_plan_version = v;
      }),
      updateIngestReviewStatus: vi.fn(async (_id: string, s: string) => {
        review.status = s;
      }),
      createIngestReviewMessage: vi.fn(async () => undefined),
      createIngestJob: vi.fn(async (job: IngestJob) => {
        job.id = `job-${jobs.length + 1}`;
        jobs.push(job);
      }),
      getJobEventsMaxCount: vi.fn(async () => 200),
      insertIngestJobEvent: vi.fn(async () => undefined),
      markIngestJobSucceeded: vi.fn(async () => undefined),
      getIngestJob: vi.fn(async () => null),
      createActivityLog: vi.fn(async () => undefined),
    } as unknown as Store;

    const fakePipeline = {
      setIngestRunner: vi.fn(),
      setMcpRouter: vi.fn(),
      setDocLanguage: vi.fn(),
      setWorkspaceRules: vi.fn(),
      setPolicyHints: vi.fn(),
      currentRecorder: () => null,
      planOnly: vi.fn(async () => ({
        planMarkdown: "# Plan",
        planJson: JSON.stringify({ summary: "ok", changes: [] }),
      })),
    } as unknown as Pipeline;

    const processor = new JobProcessor(db, "/tmp/unused");
    await (
      processor as unknown as {
        processReviewPlanJob: (pipeline: Pipeline, job: IngestJob) => Promise<void>;
      }
    ).processReviewPlanJob(fakePipeline, {
      id: "plan-job-1",
      parent_job_id: "",
      input_type: "review_plan",
      source_path: "ingest/sessions/2026-12/sess.md",
      source_ref: "review:rev-legacy",
      archive_file_id: "arch-legacy",
      status: "running",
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
    });

    expect(review.status).toBe("approved");
    expect(review.approved_plan_version).toBe(1);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.input_type).toBe("review_apply");
    expect(jobs[0]?.source_ref).toBe("review:rev-legacy");
  });

  it("preserves archive file location and folder metadata on finalizeWikiApply", async () => {
    const updateArchiveFileLocation = vi.fn(async () => undefined);
    const updateArchiveFolder = vi.fn(async () => undefined);
    const folders = new Map([
      [
        "system-network",
        {
          path: "system-network",
          display_name: "系统与网络",
          description: "系统网络根",
          sort_order: 10,
        },
      ],
      [
        "system-network/proxy-dns",
        {
          path: "system-network/proxy-dns",
          display_name: "代理与 DNS",
          description: "DNS 解析",
          sort_order: 1,
        },
      ],
    ]);
    const db = {
      listFolders: async () => [],
      listDocumentsWithContent: async () => [],
      getDocumentByRelativePath: async () => null,
      getIngestJob: async () => ({ id: "job-2", archive_file_id: "arch-2" }),
      getArchiveFile: async () => ({
        id: "arch-2",
        folder_path: "ingest/2026-11",
        filename: "dns.md",
      }),
      updateArchiveFileLocation,
      getFolder: async (path: string) => folders.get(path) ?? null,
      updateArchiveFolder,
      listDocumentsFiltered: async () => [],
      applyChangeSet: async () => undefined,
      getConfig: async () => "",
      insertIngestJobEvent: async () => undefined,
      createActivityLog: vi.fn(async () => undefined),
    } as unknown as Store;

    const processor = new JobProcessor(db, "/tmp/unused");
    await (
      processor as unknown as {
        finalizeWikiApply: (
          jobId: string,
          archivePath: string,
          planJson: string,
          result: { written: string[]; deleted: string[] },
        ) => Promise<void>;
      }
    ).finalizeWikiApply("job-2", "", "", { written: ["wiki/system-network/proxy-dns/dns.md"], deleted: [] });

    expect(updateArchiveFileLocation).not.toHaveBeenCalled();
    expect(updateArchiveFolder).not.toHaveBeenCalled();
  });

  it("updates archive sync_status to synced on markArchiveSyncSucceeded", async () => {
    const updateArchiveFileSyncState = vi.fn(async () => null);
    const db = {
      getArchiveFile: vi.fn(async () => ({ id: "arch-3", sha256: "sha-3" })),
      updateArchiveFileSyncState,
      createActivityLog: vi.fn(async () => undefined),
    } as unknown as Store;

    const processor = new JobProcessor(db, "/tmp/unused");
    await (
      processor as unknown as {
        markArchiveSyncSucceeded: (archiveFileId: string, knownSha: string | undefined, jobId: string) => Promise<void>;
      }
    ).markArchiveSyncSucceeded("arch-3", undefined, "job-4");

    expect(updateArchiveFileSyncState).toHaveBeenCalledWith(
      "arch-3",
      expect.objectContaining({
        sync_status: "synced",
        ingested_sha256: "sha-3",
        last_review_id: "",
        ingest_job_id: "job-4",
      }),
    );
  });
});
