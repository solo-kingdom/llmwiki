import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { ArchiveFile, Document, IngestJob } from "../store/types.js";
import {
  handleArchiveMoveOrPolicyChange,
  parseArchiveSyncDebounceSeconds,
  parseArchiveSyncTriggerMode,
  scheduleArchiveDelete,
  scheduleArchiveSync,
} from "./sync_scheduler.js";

function makeFile(overrides: Partial<ArchiveFile> = {}): ArchiveFile {
  return {
    id: "af-1",
    folder_path: "notes",
    filename: "doc.md",
    relative_path: "notes/doc.md",
    media_type: "text/markdown",
    kind: "markdown",
    size: 12,
    sha256: "sha-new",
    storage_backend: "db",
    storage_key: "",
    origin: "upload",
    source_ref: "",
    ingest_job_id: "",
    sync_policy: "inherit",
    sync_status: "untracked",
    ingested_sha256: "",
    created_at: "",
    updated_at: "",
    ...overrides,
  };
}

function makeMockStore(opts: {
  spaceDefault?: "auto" | "manual" | "ignore";
  debounce?: string;
} = {}) {
  const jobs: IngestJob[] = [];
  const syncUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const db = {
    spaceId: "default",
    getSpace: vi.fn(async () => ({
      id: "default",
      archive_default_sync_policy: opts.spaceDefault ?? "manual",
    })),
    listArchiveFolders: vi.fn(async () => []),
    getConfig: vi.fn(async (key: string) =>
      key === "archive_sync_debounce_seconds" ? (opts.debounce ?? "20") : "",
    ),
    findQueuedArchiveSyncJob: vi.fn(async (afId: string) => {
      return jobs.find((j) => j.archive_file_id === afId && j.status === "queued") ?? null;
    }),
    rescheduleQueuedArchiveSyncJob: vi.fn(async (jobId: string, patch: Partial<IngestJob>) => {
      const job = jobs.find((j) => j.id === jobId);
      if (!job) return null;
      Object.assign(job, patch);
      return job;
    }),
    createIngestJob: vi.fn(async (job: IngestJob) => {
      job.id = `job-${jobs.length + 1}`;
      jobs.push(job);
    }),
    updateArchiveFileSyncState: vi.fn(async (id: string, patch: Record<string, unknown>) => {
      syncUpdates.push({ id, patch });
      return null;
    }),
  } as unknown as Store;
  return { db, jobs, syncUpdates };
}

describe("archive sync_scheduler", () => {
  it("parses sync mode and debounce seconds", () => {
    expect(parseArchiveSyncTriggerMode(undefined)).toBe("auto");
    expect(parseArchiveSyncTriggerMode("NOW")).toBe("now");
    expect(() => parseArchiveSyncTriggerMode("invalid")).toThrow();

    expect(parseArchiveSyncDebounceSeconds("")).toBe(20);
    expect(parseArchiveSyncDebounceSeconds("0")).toBe(0);
    expect(() => parseArchiveSyncDebounceSeconds("999")).toThrow();
  });

  it("marks dirty on manual/skip when sha256 diverges from ingested_sha256", async () => {
    const { db, jobs, syncUpdates } = makeMockStore({ spaceDefault: "manual" });
    const file = makeFile({ ingested_sha256: "sha-old", sha256: "sha-new", sync_status: "synced" });

    const res = await scheduleArchiveSync(db, "/tmp/ws", file, "archive_update", { sync: "auto" });
    expect(res).toMatchObject({ action: "manual", sync_status: "dirty" });
    expect(jobs).toHaveLength(0);
    expect(syncUpdates[0]?.patch).toMatchObject({ sync_status: "dirty" });

    const skipRes = await scheduleArchiveSync(db, "/tmp/ws", file, "archive_update", { sync: "skip" });
    expect(skipRes).toMatchObject({ action: "skipped", sync_status: "dirty" });
  });

  it("queues debounced job on auto and coalesces subsequent updates while keeping archive_create", async () => {
    const { db, jobs, syncUpdates } = makeMockStore({ spaceDefault: "auto", debounce: "30" });
    const file = makeFile();
    const t0 = new Date("2026-12-02T10:00:00.000Z");

    const first = await scheduleArchiveSync(db, "/tmp/ws", file, "archive_create", { now: t0 });
    expect(first).toMatchObject({
      action: "queued",
      effective_policy: "auto",
      sync_status: "pending",
      job_id: "job-1",
      run_after: "2026-12-02 10:00:30",
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.input_type).toBe("archive_create");

    const t1 = new Date("2026-12-02T10:00:10.000Z");
    const second = await scheduleArchiveSync(db, "/tmp/ws", file, "archive_update", { now: t1 });
    expect(second).toMatchObject({
      action: "coalesced",
      sync_status: "pending",
      job_id: "job-1",
      run_after: "2026-12-02 10:00:40",
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.input_type).toBe("archive_create");
    expect(syncUpdates.at(-1)?.patch).toMatchObject({ sync_status: "pending", ingest_job_id: "job-1" });
  });

  it("bypasses debounce and manual policy when sync=now, and marks unsupported extensions ignored", async () => {
    const { db, jobs } = makeMockStore({ spaceDefault: "manual" });
    const mdFile = makeFile();

    const nowRes = await scheduleArchiveSync(db, "/tmp/ws", mdFile, "archive_update", { sync: "now" });
    expect(nowRes).toMatchObject({ action: "queued", run_after: "", sync_status: "pending" });
    expect(jobs[0]?.run_after).toBe("");

    const binFile = makeFile({ id: "af-2", filename: "video.mp4", relative_path: "notes/video.mp4" });
    const unsupportedRes = await scheduleArchiveSync(db, "/tmp/ws", binFile, "archive_create", { sync: "now" });
    expect(unsupportedRes).toMatchObject({ action: "unsupported", sync_status: "ignored" });
  });

  it("scheduleArchiveDelete hard-deletes unlinked/manual/skip files and soft-queues linked auto files", async () => {
    const { db, jobs } = makeMockStore({ spaceDefault: "auto" });
    const deleteFile = vi.fn(async (id: string) => makeFile({ id }));
    const softDeleteArchiveFile = vi.fn(async (id: string) => makeFile({ id, deleted_at: "2026-12-02 10:00:00" }));
    const cancelQueuedArchiveSyncJobs = vi.fn(async () => 1);
    let linkedDocs: Array<{ document_id: string }> = [];

    const extDb = Object.assign(db, {
      listArchiveFileDocuments: vi.fn(async () => linkedDocs),
      softDeleteArchiveFile,
      cancelQueuedArchiveSyncJobs,
    });

    // Unlinked -> hard delete immediately
    const file1 = makeFile({ id: "af-unlinked" });
    const res1 = await scheduleArchiveDelete(extDb, { deleteFile }, "/tmp/ws", file1);
    expect(res1).toEqual({ deleted: true, mode: "hard", linked_documents: 0 });
    expect(deleteFile).toHaveBeenCalledWith("af-unlinked");
    expect(softDeleteArchiveFile).not.toHaveBeenCalled();

    // Linked + sync=skip -> hard delete immediately
    linkedDocs = [{ document_id: "doc-1" }];
    const file2 = makeFile({ id: "af-skip" });
    const res2 = await scheduleArchiveDelete(extDb, { deleteFile }, "/tmp/ws", file2, { sync: "skip" });
    expect(res2).toEqual({ deleted: true, mode: "hard", linked_documents: 1 });
    expect(deleteFile).toHaveBeenCalledWith("af-skip");

    // Linked + auto -> soft delete + enqueue archive_delete + cancel queued sync jobs
    const file3 = makeFile({ id: "af-auto" });
    const res3 = await scheduleArchiveDelete(extDb, { deleteFile }, "/tmp/ws", file3, { sync: "auto" });
    expect(res3).toMatchObject({
      deleted: true,
      mode: "soft_queued",
      job_id: "job-1",
      linked_documents: 1,
    });
    expect(cancelQueuedArchiveSyncJobs).toHaveBeenCalledWith("af-auto");
    expect(softDeleteArchiveFile).toHaveBeenCalledWith("af-auto");
    expect(jobs[0]?.input_type).toBe("archive_delete");
  });

  it("scheduleArchiveDelete hard-deletes when space falls back to manual", async () => {
    const { db, jobs } = makeMockStore({ spaceDefault: "manual" });
    const deleteFile = vi.fn(async (id: string) => makeFile({ id }));
    const extDb = Object.assign(db, {
      listArchiveFileDocuments: vi.fn(async () => [{ document_id: "doc-1" }]),
      softDeleteArchiveFile: vi.fn(async () => null),
      cancelQueuedArchiveSyncJobs: vi.fn(async () => 0),
    });

    const res = await scheduleArchiveDelete(extDb, { deleteFile }, "/tmp/ws", makeFile());
    expect(res).toEqual({ deleted: true, mode: "hard", linked_documents: 1 });
    expect(jobs).toHaveLength(0);
  });

  it("handleArchiveMoveOrPolicyChange refreshes literal archive paths zero-LLM and enqueues archive_create only for unsynced files entering auto", async () => {
    const { db, jobs } = makeMockStore({ spaceDefault: "manual", debounce: "0" });
    const applyChangeSet = vi.fn(async () => undefined);
    const docs = new Map<string, Document>([
      [
        "doc-1",
        {
          id: "doc-1",
          user_id: "u1",
          filename: "guide.md",
          title: "Guide",
          path: "wiki/ops/guide.md",
          relative_path: "wiki/ops/guide.md",
          source_kind: "wiki",
          file_type: "markdown",
          file_size: 40,
          document_number: 1,
          status: "active",
          page_count: 1,
          content: "# Guide\n\nSee source `inbox/old.md` for details.",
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
        },
      ],
    ]);
    const extDb = Object.assign(db, {
      listArchiveFileDocuments: vi.fn(async () => [{ document_id: "doc-1" }]),
      getDocument: vi.fn(async (id: string) => docs.get(id) ?? null),
      applyChangeSet,
    });

    // Unsynced file moves & switches policy to auto -> refreshes ref + queues archive_create
    const beforeFile = makeFile({ relative_path: "inbox/old.md", folder_path: "inbox", filename: "old.md", sync_policy: "inherit" });
    const afterFile = makeFile({ relative_path: "notes/new.md", folder_path: "notes", filename: "new.md", sync_policy: "auto" });
    const res1 = await handleArchiveMoveOrPolicyChange(extDb, "/tmp/ws", beforeFile, afterFile, {
      beforeEffectivePolicy: "manual",
    });

    expect(res1.refreshed_documents).toEqual(["wiki/ops/guide.md"]);
    expect(applyChangeSet).toHaveBeenCalledTimes(1);
    const updatedWrite = (applyChangeSet.mock.calls[0] as unknown[])[1] as Array<{ document: Document }>;
    expect(updatedWrite[0]?.document.content).toContain("notes/new.md");
    expect(updatedWrite[0]?.document.content).not.toContain("inbox/old.md");
    expect(res1.sync_result?.action).toBe("queued");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.input_type).toBe("archive_create");

    // Already-synced file switching to auto -> does NOT enqueue duplicate archive_create
    const syncedBefore = makeFile({ relative_path: "notes/synced.md", ingested_sha256: "sha-new", sync_status: "synced" });
    const syncedAfter = makeFile({ relative_path: "notes/synced.md", ingested_sha256: "sha-new", sync_status: "synced", sync_policy: "auto" });
    const res2 = await handleArchiveMoveOrPolicyChange(extDb, "/tmp/ws", syncedBefore, syncedAfter, {
      beforeEffectivePolicy: "manual",
    });
    expect(res2.sync_result).toBeUndefined();
    expect(jobs).toHaveLength(1);
  });
});
