import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { ArchiveFile, IngestJob } from "../store/types.js";
import {
  parseArchiveSyncDebounceSeconds,
  parseArchiveSyncTriggerMode,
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
});
