import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type {
  Document,
  IngestJob,
  IngestReview,
  IngestReviewPlan,
  PageWrite,
  WikiFolderWithCounts,
} from "../store/types.js";
import { JobProcessor } from "./processor.js";

function wikiDoc(id: string, relPath: string, title: string): Document {
  return {
    id,
    user_id: "default",
    filename: relPath.split("/").pop()!,
    title,
    path: `/${relPath.split("/").slice(0, -1).join("/")}/`,
    relative_path: relPath,
    source_kind: "wiki",
    file_type: "md",
    file_size: 100,
    document_number: 1,
    status: "ready",
    page_count: 0,
    content: `---\ntitle: ${title}\ntype: synthesis\n---\n# ${title}\n`,
    tags: [],
    date: "2026-12-04",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "",
    content_hash: `hash-${id}`,
    stale_since: "",
    highlights: "[]",
    created_at: "",
    updated_at: "",
    page_type: "synthesis",
  };
}

function makeMockStore(
  initialMode: "auto" | "suggest" | "off" = "auto",
  structurePolicyMode: "legacy" | "report" | "enforce" = "legacy",
) {
  const docs = new Map<string, Document>([
    ["1", wikiDoc("1", "wiki/data-ads/ad-creative/a.md", "FEG 创意在离线数据流：服务边界与端到端链路")],
    ["2", wikiDoc("2", "wiki/data-ads/ad-creative/b.md", "FEG 创意在离线数据流：核心 ID 与枚举字典")],
    ["3", wikiDoc("3", "wiki/data-ads/ad-creative/c.md", "FEG 创意在离线数据流：配置存放与数据样例总览")],
  ]);
  const folders: WikiFolderWithCounts[] = [
    { path: "data-ads", display_name: "广告数据", description: "", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 3 },
    { path: "data-ads/ad-creative", display_name: "广告创意", description: "", sort_order: 0, created_at: "", updated_at: "", direct_count: 3, total_count: 3 },
  ];
  const jobs: IngestJob[] = [];
  const reviews: IngestReview[] = [];
  const reviewPlans: IngestReviewPlan[] = [];
  const changeSets: Array<{ id: string; kind: string; summary: string }> = [];
  let mode = initialMode;

  const db = {
    spaceId: "default",
    getConfig: vi.fn(async (key: string) => {
      if (key === "auto_cluster_mode") return mode;
      if (key === "auto_cluster_min_size") return "3";
      if (key === "auto_cluster_debounce_seconds") return "30";
      if (key === "structure_policy_mode") return structurePolicyMode;
      return "";
    }),
    setMode: (next: "auto" | "suggest" | "off") => {
      mode = next;
    },
    getSpace: vi.fn().mockResolvedValue(null),
    listDocumentsWithContent: vi.fn(async () => [...docs.values()]),
    listDocumentsFiltered: vi.fn(async () => [...docs.values()]),
    getDocument: vi.fn(async (id: string) => docs.get(id) ?? null),
    getDocumentByRelativePath: vi.fn(async (rel: string) => [...docs.values()].find((d) => d.relative_path === rel) ?? null),
    listFolders: vi.fn(async () => folders),
    getFolder: vi.fn(async (p: string) => folders.find((f) => f.path === p) ?? null),
    createFolder: vi.fn(async (input: { path: string; display_name?: string; description?: string; sort_order?: number }) => {
      const f: WikiFolderWithCounts = {
        path: input.path,
        display_name: input.display_name ?? "",
        description: input.description ?? "",
        sort_order: input.sort_order ?? 0,
        created_at: "",
        updated_at: "",
        direct_count: 0,
        total_count: 0,
      };
      folders.push(f);
      return f;
    }),
    applyChangeSet: vi.fn(async (cs: { id: string; kind: string; summary: string }, writes: PageWrite[]) => {
      changeSets.push({ id: cs.id, kind: cs.kind, summary: cs.summary });
      for (const w of writes) {
        if (w.document) docs.set(w.document.id, w.document);
      }
    }),
    listChangeSets: vi.fn(async () => ({ changes: [], total: 0 })),
    createIngestJob: vi.fn(async (job: IngestJob) => {
      job.id = `job-${jobs.length + 1}`;
      jobs.push(job);
    }),
    getIngestJob: vi.fn(async (id: string) => jobs.find((j) => j.id === id) ?? null),
    getIngestJobBySourceRef: vi.fn(async (ref: string, type: string) =>
      jobs.find((j) => j.source_ref === ref && j.input_type === type && j.status === "queued") ?? null,
    ),
    rescheduleQueuedArchiveSyncJob: vi.fn(async (id: string, patch: { run_after: string }) => {
      const target = jobs.find((j) => j.id === id);
      if (target) target.run_after = patch.run_after;
      return target ?? null;
    }),
    claimNextIngestJob: vi.fn(async () => {
      const next = jobs.find((j) => j.status === "queued");
      if (!next) return null;
      next.status = "running";
      return next;
    }),
    markIngestJobSucceeded: vi.fn(async (id: string, summary: string) => {
      const target = jobs.find((j) => j.id === id);
      if (target) {
        target.status = "succeeded";
        target.result_summary = summary;
      }
    }),
    markIngestJobFailed: vi.fn(async (id: string, code: string, msg: string) => {
      const target = jobs.find((j) => j.id === id);
      if (target) {
        target.status = "failed";
        target.error_code = code;
        target.error_message = msg;
      }
    }),
    updateIngestJobFailure: vi.fn(async (id: string, code: string, msg: string) => {
      const target = jobs.find((j) => j.id === id);
      if (target) {
        target.status = "failed";
        target.error_code = code;
        target.error_message = msg;
      }
    }),
    clearIngestJobLease: vi.fn(async () => undefined),
    heartbeatIngestJob: vi.fn(async () => undefined),
    insertIngestJobEvent: vi.fn(async () => undefined),
    createActivityLog: vi.fn(async () => undefined),
    createIngestReview: vi.fn(async (rev: IngestReview) => {
      rev.id = `rev-${reviews.length + 1}`;
      reviews.push(rev);
    }),
    createIngestReviewPlan: vi.fn(async (plan: IngestReviewPlan) => {
      plan.id = `plan-${reviewPlans.length + 1}`;
      reviewPlans.push(plan);
    }),
    listReferenceEntries: vi.fn().mockResolvedValue([]),
    replaceReferenceEntriesInTx: vi.fn().mockResolvedValue(undefined),
    replaceReferencesInTx: vi.fn().mockResolvedValue(undefined),
  } as unknown as Store & { setMode: (m: "auto" | "suggest" | "off") => void };

  return { db, docs, folders, jobs, reviews, reviewPlans, changeSets };
}

describe("JobProcessor auto_cluster", () => {
  it("debounces and executes auto_cluster in auto mode, moving clustered pages under a new subfolder", async () => {
    const { db, docs, folders, jobs, changeSets } = makeMockStore("auto");
    const processor = new JobProcessor(db, "/tmp/ws");

    // Simulate post-apply hook twice for the same folder -> single coalesced queued job
    await (processor as unknown as { finalizeWikiApply: Function }).finalizeWikiApply(
      "orig-1",
      "",
      "",
      { written: ["wiki/data-ads/ad-creative/a.md"], deleted: [] },
    );
    await (processor as unknown as { finalizeWikiApply: Function }).finalizeWikiApply(
      "orig-2",
      "",
      "",
      { written: ["wiki/data-ads/ad-creative/b.md"], deleted: [] },
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.input_type).toBe("auto_cluster");
    expect(jobs[0]?.source_path).toBe("data-ads/ad-creative");
    expect(jobs[0]?.run_after).toBeTruthy();

    await processor.processNext();
    expect(jobs[0]?.status).toBe("succeeded");
    expect(changeSets).toHaveLength(1);
    expect(changeSets[0]?.kind).toBe("ingest");
    expect(folders.some((f) => f.path.startsWith("data-ads/ad-creative/"))).toBe(true);
    expect([...docs.values()].every((d) => d.relative_path.startsWith("wiki/data-ads/ad-creative/feg-"))).toBe(true);
  });

  it("creates an ingest_review in suggest mode without moving files", async () => {
    const { db, docs, jobs, reviews, reviewPlans, changeSets } = makeMockStore("suggest");
    const processor = new JobProcessor(db, "/tmp/ws");

    await (processor as unknown as { finalizeWikiApply: Function }).finalizeWikiApply(
      "orig-1",
      "",
      "",
      { written: ["wiki/data-ads/ad-creative/a.md"], deleted: [] },
    );
    expect(jobs).toHaveLength(1);

    await processor.processNext();
    expect(jobs[0]?.status).toBe("succeeded");
    expect(changeSets).toHaveLength(0);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.trigger_code).toBe("auto_cluster");
    expect(reviewPlans).toHaveLength(1);
    expect([...docs.values()].every((d) => d.relative_path.startsWith("wiki/data-ads/ad-creative/") && d.relative_path.split("/").length === 4)).toBe(true);
  });

  it("skips scheduling when auto_cluster_mode is off", async () => {
    const { db, jobs } = makeMockStore("off");
    const processor = new JobProcessor(db, "/tmp/ws");

    await (processor as unknown as { finalizeWikiApply: Function }).finalizeWikiApply(
      "orig-1",
      "",
      "",
      { written: ["wiki/data-ads/ad-creative/a.md"], deleted: [] },
    );
    expect(jobs).toHaveLength(0);
  });

  it("defers auto_cluster when another non-cluster ingest job is running", async () => {
    const { db, jobs, changeSets } = makeMockStore("auto");
    const deferIngestJob = vi.fn(async (id: string, runAfter: string, summary?: string) => {
      const target = jobs.find((j) => j.id === id);
      if (target) {
        target.status = "queued";
        target.run_after = runAfter;
        target.result_summary = summary ?? "";
      }
    });
    (db as unknown as Record<string, unknown>).hasRunningNonClusterIngestJobs = vi.fn(async () => true);
    (db as unknown as Record<string, unknown>).deferIngestJob = deferIngestJob;

    const processor = new JobProcessor(db, "/tmp/ws");
    await (processor as unknown as { finalizeWikiApply: Function }).finalizeWikiApply(
      "orig-1",
      "",
      "",
      { written: ["wiki/data-ads/ad-creative/a.md"], deleted: [] },
    );
    expect(jobs).toHaveLength(1);

    await processor.processNext();
    expect(deferIngestJob).toHaveBeenCalledTimes(1);
    expect(jobs[0]?.status).toBe("queued");
    expect(changeSets).toHaveLength(0);
  });

  it("succeeds in enforce mode when auto_cluster creates a new subfolder", async () => {
    const { db, docs, folders, jobs, changeSets } = makeMockStore("auto", "enforce");
    const processor = new JobProcessor(db, "/tmp/ws");

    await (processor as unknown as { finalizeWikiApply: Function }).finalizeWikiApply(
      "orig-1",
      "",
      "",
      { written: ["wiki/data-ads/ad-creative/a.md"], deleted: [] },
    );

    expect(jobs).toHaveLength(1);
    await processor.processNext();
    expect(jobs[0]?.error_message ?? "").toBe("");
    expect(jobs[0]?.status).toBe("succeeded");
    expect(changeSets).toHaveLength(1);
    expect(folders.some((f) => f.path.startsWith("data-ads/ad-creative/"))).toBe(true);
    expect([...docs.values()].every((d) => d.relative_path.startsWith("wiki/data-ads/ad-creative/feg-"))).toBe(true);
  });
});
