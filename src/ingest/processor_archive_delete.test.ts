import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { ArchiveFile, ChangeSet, Document, IngestJob, PageWrite } from "../store/types.js";
import { JobProcessor } from "./processor.js";

function makeArchive(id = "af-1"): ArchiveFile {
  return {
    id,
    folder_path: "notes",
    filename: "source.md",
    relative_path: "notes/source.md",
    media_type: "text/markdown",
    kind: "markdown",
    size: 20,
    sha256: "sha-1",
    storage_backend: "db",
    storage_key: "",
    origin: "upload",
    source_ref: "",
    ingest_job_id: "job-del",
    sync_status: "pending",
    deleted_at: "2026-12-02 10:00:00",
    created_at: "",
    updated_at: "",
  };
}

function makeDoc(id: string, relPath: string): Document {
  return {
    id,
    user_id: "u1",
    filename: relPath.split("/").pop() ?? "page.md",
    title: "Test Page",
    path: relPath,
    relative_path: relPath,
    source_kind: "wiki",
    file_type: "markdown",
    file_size: 50,
    document_number: 1,
    status: "active",
    page_count: 1,
    content: "---\ntitle: Test Page\ndate: 2026-12-02\ntype: experience\nstatus: active\n---\n\nBody.",
    tags: [],
    date: "2026-12-02",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "markdown",
    content_hash: "h1",
    stale_since: "",
    highlights: "",
    created_at: "",
    updated_at: "",
  };
}

function makeDeleteJob(archiveId = "af-1"): IngestJob {
  return {
    id: "job-del",
    parent_job_id: "",
    input_type: "archive_delete",
    source_path: "notes/source.md",
    source_ref: `archive-delete:${archiveId}`,
    archive_file_id: archiveId,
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
  };
}

describe("JobProcessor archive_delete convergence", () => {
  it("archives sole-source unedited Wiki page and physically deletes the archive", async () => {
    const doc = makeDoc("doc-sole", "wiki/ops/sole.md");
    const archive = makeArchive("af-1");
    const applied: Array<{ cs: ChangeSet; writes: PageWrite[] }> = [];
    const deleteArchiveFile = vi.fn(async () => archive);
    const markIngestJobSucceeded = vi.fn(async () => undefined);

    const db = {
      spaceId: "default",
      getArchiveFile: vi.fn(async () => archive),
      listArchiveFileDocuments: vi.fn(async () => [{ document_id: doc.id, relative_path: doc.relative_path }]),
      getDocument: vi.fn(async () => doc),
      listDocumentArchiveSources: vi.fn(async () => []),
      listPageRevisions: vi.fn(async () => [{ id: "rev-1", change_set_id: "cs-ingest" }]),
      getChangeSet: vi.fn(async () => ({ id: "cs-ingest", kind: "ingest" })),
      applyChangeSet: vi.fn(async (cs: ChangeSet, writes: PageWrite[]) => {
        applied.push({ cs, writes });
      }),
      deleteArchiveFile,
      markIngestJobSucceeded,
      getIngestJob: vi.fn(async () => null),
      insertIngestJobEvent: vi.fn(async () => undefined),
      getJobEventsMaxCount: vi.fn(async () => 100),
      clearIngestJobLease: vi.fn(async () => undefined),
      touchIngestJobHeartbeat: vi.fn(async () => undefined),
      createActivityLog: vi.fn(async () => undefined),
      getAllConfig: vi.fn(async () => ({})),
    } as unknown as Store;

    const processor = new JobProcessor(db, "/tmp/ws");
    await (processor as unknown as { processArchiveDeleteJob: (job: IngestJob) => Promise<void> }).processArchiveDeleteJob(
      makeDeleteJob("af-1"),
    );

    expect(applied).toHaveLength(1);
    expect(applied[0]?.writes[0]?.operation).toBe("archive");
    expect(applied[0]?.writes[0]?.document?.archived_at).toBeTruthy();
    expect(applied[0]?.writes[0]?.document?.archive_reason).toContain("notes/source.md");
    expect(deleteArchiveFile).toHaveBeenCalledWith("af-1");
    expect(markIngestJobSucceeded).toHaveBeenCalledWith(
      "job-del",
      expect.stringContaining("archived 1, stale 0"),
    );
  });

  it("marks multi-source Wiki page stale without archiving and unlinks the deleted archive", async () => {
    const doc = makeDoc("doc-multi", "wiki/ops/multi.md");
    const archive = makeArchive("af-2");
    const applied: Array<{ cs: ChangeSet; writes: PageWrite[] }> = [];
    const unlinkDocumentArchiveSource = vi.fn(async () => true);
    const propagateStaleness = vi.fn(async () => undefined);
    const deleteArchiveFile = vi.fn(async () => archive);
    const markIngestJobSucceeded = vi.fn(async () => undefined);

    const db = {
      spaceId: "default",
      getArchiveFile: vi.fn(async () => archive),
      listArchiveFileDocuments: vi.fn(async () => [{ document_id: doc.id, relative_path: doc.relative_path }]),
      getDocument: vi.fn(async () => doc),
      listDocumentArchiveSources: vi.fn(async () => [{ id: "af-other" }]),
      listPageRevisions: vi.fn(async () => []),
      unlinkDocumentArchiveSource,
      propagateStaleness,
      applyChangeSet: vi.fn(async (cs: ChangeSet, writes: PageWrite[]) => {
        applied.push({ cs, writes });
      }),
      deleteArchiveFile,
      markIngestJobSucceeded,
      getIngestJob: vi.fn(async () => null),
      createActivityLog: vi.fn(async () => undefined),
      getAllConfig: vi.fn(async () => ({})),
    } as unknown as Store;

    const processor = new JobProcessor(db, "/tmp/ws");
    await (processor as unknown as { processArchiveDeleteJob: (job: IngestJob) => Promise<void> }).processArchiveDeleteJob(
      makeDeleteJob("af-2"),
    );

    expect(unlinkDocumentArchiveSource).toHaveBeenCalledWith("doc-multi", "af-2");
    expect(propagateStaleness).toHaveBeenCalledWith("doc-multi");
    expect(applied).toHaveLength(1);
    expect(applied[0]?.writes[0]?.operation).toBe("update");
    expect(applied[0]?.writes[0]?.document?.page_status).not.toBe("stale");
    expect(applied[0]?.writes[0]?.document?.stale_since).toBeTruthy();
    expect(applied[0]?.writes[0]?.document?.content).not.toContain("status: stale");
    expect(applied[0]?.writes[0]?.document?.archived_at).toBeFalsy();
    expect(deleteArchiveFile).toHaveBeenCalledWith("af-2");
    expect(markIngestJobSucceeded).toHaveBeenCalledWith(
      "job-del",
      expect.stringContaining("archived 0, stale 1"),
    );
  });

  it("marks manually-edited sole-source Wiki page stale instead of archiving", async () => {
    const doc = makeDoc("doc-manual", "wiki/ops/manual.md");
    const archive = makeArchive("af-3");
    const applied: Array<{ cs: ChangeSet; writes: PageWrite[] }> = [];
    const deleteArchiveFile = vi.fn(async () => archive);
    const markIngestJobSucceeded = vi.fn(async () => undefined);

    const db = {
      spaceId: "default",
      getArchiveFile: vi.fn(async () => archive),
      listArchiveFileDocuments: vi.fn(async () => [{ document_id: doc.id, relative_path: doc.relative_path }]),
      getDocument: vi.fn(async () => doc),
      listDocumentArchiveSources: vi.fn(async () => []),
      listPageRevisions: vi.fn(async () => [{ id: "rev-2", change_set_id: "cs-manual" }]),
      getChangeSet: vi.fn(async () => ({ id: "cs-manual", kind: "manual" })),
      applyChangeSet: vi.fn(async (cs: ChangeSet, writes: PageWrite[]) => {
        applied.push({ cs, writes });
      }),
      deleteArchiveFile,
      markIngestJobSucceeded,
      getIngestJob: vi.fn(async () => null),
      createActivityLog: vi.fn(async () => undefined),
      getAllConfig: vi.fn(async () => ({})),
    } as unknown as Store;

    const processor = new JobProcessor(db, "/tmp/ws");
    await (processor as unknown as { processArchiveDeleteJob: (job: IngestJob) => Promise<void> }).processArchiveDeleteJob(
      makeDeleteJob("af-3"),
    );

    expect(applied).toHaveLength(1);
    expect(applied[0]?.writes[0]?.operation).toBe("update");
    expect(applied[0]?.writes[0]?.document?.page_status).not.toBe("stale");
    expect(applied[0]?.writes[0]?.document?.stale_since).toBeTruthy();
    expect(applied[0]?.writes[0]?.document?.content).not.toContain("status: stale");
    expect(applied[0]?.writes[0]?.document?.archived_at).toBeFalsy();
    expect(deleteArchiveFile).toHaveBeenCalledWith("af-3");
    expect(markIngestJobSucceeded).toHaveBeenCalledWith(
      "job-del",
      expect.stringContaining("archived 0, stale 1"),
    );
  });
});
