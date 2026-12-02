import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import type { IngestReview, IngestReviewMessage } from "../store/types.js";

function makeReviewApp(initialStatus = "ready_for_review") {
  const review: IngestReview = {
    id: "rev-1",
    space_id: "development",
    session_id: "",
    archive_source_path: "ingest/texts/2026-12/grepom.md",
    archive_file_id: "af-1",
    status: initialStatus,
    current_plan_version: 1,
    approved_plan_version: 0,
    created_at: "2026-12-02T00:00:00Z",
    updated_at: "2026-12-02T00:00:00Z",
    deep_organize: false,
    trigger_code: "folder_review",
    trigger_reason: "提议新建非开放域目录 [dev-tools/grepom]",
    source_job_id: "job-1",
    review_mode: "manual",
  };
  const messages: IngestReviewMessage[] = [
    {
      id: "msg-1",
      review_id: "rev-1",
      role: "assistant",
      message_type: "auto_review",
      content: "自动评审转人工：需要确认目录",
      created_at: "2026-12-02T00:00:01Z",
    },
  ];
  const store = {
    spaceId: "development",
    getConfig: vi.fn(async () => ""),
    setConfig: vi.fn(async () => undefined),
    getAllConfig: vi.fn(async () => ({})),
    getIngestReview: vi.fn(async (id: string) => (id === "rev-1" ? { ...review } : null)),
    listIngestReviewMessages: vi.fn(async (id: string) => (id === "rev-1" ? [...messages] : [])),
    updateIngestReviewStatus: vi.fn(async (id: string, status: string) => {
      if (id === "rev-1") review.status = status;
    }),
    createIngestReviewMessage: vi.fn(async (msg: IngestReviewMessage) => {
      messages.push({ ...msg, id: `msg-${messages.length + 1}`, created_at: "2026-12-02T00:01:00Z" });
    }),
    setIngestReviewApprovedPlan: vi.fn(async (id: string, v: number) => {
      if (id === "rev-1") review.approved_plan_version = v;
    }),
    createIngestJob: vi.fn(async (job: { id: string }) => {
      job.id = "apply-job-1";
    }),
    getJobEventsMaxCount: vi.fn(async () => 200),
    insertIngestJobEvent: vi.fn(async () => undefined),
    getArchiveFile: vi.fn(async () => ({
      id: "af-1",
      sha256: "sha-cur",
      ingested_sha256: "sha-old",
    })),
    updateArchiveFileSyncState: vi.fn(async () => null),
    insertActivityLog: vi.fn(async () => undefined),
  } as unknown as Store;

  const app = createApp({
    db: store,
    token: "",
    publicWiki: true,
    noMcp: true,
    mcpAllowWrite: false,
    workspace: "",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });
  return { app, review, messages, store };
}

describe("ingest reviews API", () => {
  it("GET /api/v1/ingest/reviews/:id returns review and messages", async () => {
    const { app } = makeReviewApp();
    const res = await app.request("/api/v1/ingest/reviews/rev-1");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { review: IngestReview; messages: IngestReviewMessage[] };
    expect(body.review.trigger_code).toBe("folder_review");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.message_type).toBe("auto_review");
  });

  it("POST /api/v1/ingest/reviews/:id/reject transitions review to cancelled and records reason", async () => {
    const { app, review, messages, store } = makeReviewApp("ready_for_review");
    const res = await app.request("/api/v1/ingest/reviews/rev-1/reject", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "测试不需要写入该文档" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; review: IngestReview };
    expect(body.status).toBe("cancelled");
    expect(review.status).toBe("cancelled");
    expect(messages.some((m) => m.message_type === "rejection" && m.content.includes("测试不需要写入该文档"))).toBe(
      true,
    );
    expect(store.updateArchiveFileSyncState).toHaveBeenCalledWith("af-1", {
      sync_status: "dirty",
      last_review_id: "",
    });
  });

  it("POST /api/v1/ingest/reviews/:id/approve marks linked archive pending", async () => {
    const { app, store } = makeReviewApp("ready_for_review");
    const res = await app.request("/api/v1/ingest/reviews/rev-1/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(202);
    expect(store.updateArchiveFileSyncState).toHaveBeenCalledWith("af-1", {
      sync_status: "pending",
      last_review_id: "rev-1",
      ingest_job_id: "apply-job-1",
    });
  });

  it("POST /api/v1/ingest/reviews/:id/reject returns 409 for already succeeded review", async () => {
    const { app } = makeReviewApp("succeeded");
    const res = await app.request("/api/v1/ingest/reviews/rev-1/reject", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(409);
  });
});
