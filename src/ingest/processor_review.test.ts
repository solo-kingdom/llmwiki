import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import { PagePlanReviewRequiredError } from "./page_plan.js";
import { JobProcessor } from "./processor.js";

describe("JobProcessor review & archive alignment helpers", () => {
  it("auto-creates IngestReview when PagePlanReviewRequiredError carries a plan", async () => {
    const createIngestReview = vi.fn(async (r) => {
      r.id = "rev-1";
      return r;
    });
    const createIngestReviewPlan = vi.fn(async (p) => p);
    const db = {
      createIngestReview,
      createIngestReviewPlan,
    } as unknown as Store;

    const processor = new JobProcessor(db, "/tmp/unused");
    const err = new PagePlanReviewRequiredError("too many pages", {
      summary: "拆分 4 个经验页",
      pages: [
        {
          path: "wiki/system-network/proxy-dns/a.md",
          action: "create",
          type: "experience",
          title: "A",
          reuse_reason: "reason",
        },
      ],
    });
    const reviewId = await (
      processor as unknown as {
        createAutoReviewFromPlan: (
          job: { id: string; source_kind: string; source_ref: string; source_path: string; original_name: string; archive_file_id: string },
          plan: NonNullable<PagePlanReviewRequiredError["plan"]>,
        ) => Promise<string>;
      }
    ).createAutoReviewFromPlan(
      {
        id: "job-1",
        source_kind: "markdown",
        source_ref: "source.md",
        source_path: "/tmp/source.md",
        original_name: "source.md",
        archive_file_id: "arch-1",
      },
      err.plan!,
    );

    expect(reviewId).toBe("rev-1");
    expect(createIngestReview).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "rev-1",
        archive_file_id: "arch-1",
        status: "ready_for_review",
      }),
    );
    expect(createIngestReviewPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        review_id: "rev-1",
        version: 1,
      }),
    );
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

  it("updates archive sync_status to review_pending on review creation and synced on markArchiveSyncSucceeded", async () => {
    const updateArchiveFileSyncState = vi.fn(async () => null);
    const db = {
      getArchiveFile: vi.fn(async () => ({ id: "arch-3", sha256: "sha-3" })),
      updateArchiveFileSyncState,
    } as unknown as Store;

    const processor = new JobProcessor(db, "/tmp/unused");
    await (
      processor as unknown as {
        markArchiveSyncReviewPending: (archiveFileId: string, reviewId: string, jobId: string) => Promise<void>;
      }
    ).markArchiveSyncReviewPending("arch-3", "rev-3", "job-3");

    expect(updateArchiveFileSyncState).toHaveBeenCalledWith("arch-3", {
      sync_status: "review_pending",
      last_review_id: "rev-3",
      ingest_job_id: "job-3",
    });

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
