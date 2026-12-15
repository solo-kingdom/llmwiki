import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import type {
  ArchiveFile,
  IngestJob,
  IngestReview,
  IngestReviewMessage,
  IngestReviewPlan,
  IngestSession,
  IngestSessionMessage,
} from "../store/types.js";

function makeReviewAndSessionApp() {
  const review: IngestReview = {
    id: "rev-1",
    space_id: "development",
    session_id: "",
    archive_source_path: "ingest/texts/2026-12/grepom.md",
    archive_file_id: "af-1",
    status: "succeeded",
    current_plan_version: 1,
    approved_plan_version: 1,
    created_at: "2026-12-02T00:00:00Z",
    updated_at: "2026-12-02T00:00:00Z",
    deep_organize: false,
    trigger_code: "folder_review",
    trigger_reason: "自动放行目录 [dev-tools/grepom]",
    source_job_id: "job-1",
    review_mode: "auto",
  };
  const messages: IngestReviewMessage[] = [
    {
      id: "msg-1",
      review_id: "rev-1",
      role: "assistant",
      message_type: "auto_review",
      content: "自动评审通过",
      created_at: "2026-12-02T00:00:01Z",
    },
  ];
  const plans: IngestReviewPlan[] = [
    {
      id: "plan-1",
      review_id: "rev-1",
      version: 1,
      plan_markdown: "# Plan v1",
      plan_json: '{"summary":"ok","changes":[]}',
      created_at: "2026-12-02T00:00:01Z",
    },
  ];

  const sessions = new Map<string, IngestSession>([
    [
      "sess-1",
      {
        id: "sess-1",
        title: "整理 Redis 笔记",
        status: "active",
        storage_path: "",
        llm_instance_id: "",
        llm_model: "",
        mode: "ingest",
        agent_kind: "native",
        acp_agent_id: "",
        created_at: "2026-12-15T00:00:00Z",
        updated_at: "2026-12-15T00:00:00Z",
      },
    ],
  ]);
  const sessionMessages: IngestSessionMessage[] = [
    {
      id: "sm-1",
      session_id: "sess-1",
      role: "user",
      content: "请把 Redis 持久化笔记归档进 Wiki",
      message_type: "text",
      attachment_id: "",
      stream_status: "complete",
      exclude_from_archive: false,
      created_at: "2026-12-15T00:00:01Z",
    },
  ];
  const jobs: IngestJob[] = [];
  const archiveFiles: ArchiveFile[] = [];
  const createIngestReview = vi.fn(async () => undefined);

  const store = {
    spaceId: "development",
    getConfig: vi.fn(async () => ""),
    setConfig: vi.fn(async () => undefined),
    getAllConfig: vi.fn(async () => ({})),
    listIngestReviews: vi.fn(async () => [review]),
    getIngestReview: vi.fn(async (id: string) => (id === "rev-1" ? { ...review } : null)),
    listIngestReviewMessages: vi.fn(async (id: string) => (id === "rev-1" ? [...messages] : [])),
    listIngestReviewPlans: vi.fn(async (id: string) => (id === "rev-1" ? [...plans] : [])),
    createIngestReview,
    getLatestIngestReviewBySessionID: vi.fn(async () => null),
    getIngestSession: vi.fn(async (id: string) => sessions.get(id) ?? null),
    countUserSessionMessages: vi.fn(async () => 1),
    listIngestSessionMessages: vi.fn(async () => [...sessionMessages]),
    listSessionReferences: vi.fn(async () => []),
    updateIngestSessionStatusAndTitle: vi.fn(async (id: string, status: string, title: string) => {
      const s = sessions.get(id);
      if (s) {
        s.status = status;
        s.title = title;
      }
    }),
    createIngestJob: vi.fn(async (job: IngestJob) => {
      job.id = `job-${jobs.length + 1}`;
      jobs.push({ ...job });
    }),
    getIngestJobBySourceRef: vi.fn(async (ref: string, inputType: string) =>
      jobs.find((j) => j.source_ref === ref && j.input_type === inputType) ?? null,
    ),
    getJobEventsMaxCount: vi.fn(async () => 200),
    insertIngestJobEvent: vi.fn(async () => undefined),
    listIngestJobEvents: vi.fn(async () => []),
    listArchiveFiles: vi.fn(async () => [...archiveFiles]),
    getArchiveFile: vi.fn(async (id: string) => archiveFiles.find((f) => f.id === id) ?? null),
    getArchiveFileByPath: vi.fn(async () => null),
    getArchiveFileByRelativePath: vi.fn(async () => null),
    createArchiveFile: vi.fn(async (f: ArchiveFile) => {
      f.id = `af-${archiveFiles.length + 1}`;
      archiveFiles.push({ ...f });
      return f;
    }),
    createArchiveFolder: vi.fn(async () => undefined),
    listArchiveFolders: vi.fn(async () => []),
    getArchiveFolder: vi.fn(async () => ({ path: "ingest/sessions/2026-12" })),
    updateArchiveFileSyncState: vi.fn(async () => null),
    insertActivityLog: vi.fn(async () => undefined),
    createActivityLog: vi.fn(async () => undefined),
  } as unknown as Store;

  const app = createApp({
    db: store,
    token: "",
    workspace: "/tmp/llmwiki-review-test",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });
  return { app, jobs, sessions, createIngestReview };
}

describe("ingest reviews API (read-only audit) & direct session archive", () => {
  it("keeps read-only GET /api/v1/ingest/reviews* routes returning 200", async () => {
    const { app } = makeReviewAndSessionApp();
    const listRes = await app.request("/api/v1/ingest/reviews");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { reviews: IngestReview[] };
    expect(listBody.reviews).toHaveLength(1);

    const getRes = await app.request("/api/v1/ingest/reviews/rev-1");
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as { review: IngestReview; messages: IngestReviewMessage[] };
    expect(body.review.trigger_code).toBe("folder_review");
    expect(body.messages).toHaveLength(1);

    const plansRes = await app.request("/api/v1/ingest/reviews/rev-1/plans");
    expect(plansRes.status).toBe(200);
    const plansBody = (await plansRes.json()) as { plans: IngestReviewPlan[] };
    expect(plansBody.plans).toHaveLength(1);
  });

  it("removes manual review write endpoints (feedback/replan/approve/reject return 404)", async () => {
    const { app } = makeReviewAndSessionApp();
    for (const action of ["feedback", "replan", "approve", "reject"]) {
      const res = await app.request(`/api/v1/ingest/reviews/rev-1/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "test", reason: "test" }),
      });
      expect(res.status).toBe(404);
    }
  });

  it("archives session directly into session_archive job (with deep_organize hint) without creating IngestReview", async () => {
    const { app, jobs, sessions, createIngestReview } = makeReviewAndSessionApp();
    const res = await app.request("/api/v1/ingest/sessions/sess-1/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Redis 笔记归档", deep_organize: true }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { job_id: string; status: string; archive_file_id: string; session_id: string };
    expect(body.job_id).toBe("job-1");
    expect(body.status).toBe("queued");
    expect(body.session_id).toBe("sess-1");
    expect(createIngestReview).not.toHaveBeenCalled();
    expect(sessions.get("sess-1")?.status).toBe("archived");
    expect(jobs[0]?.input_type).toBe("session_archive");
    expect(jobs[0]?.source_ref).toBe("session:sess-1");
    expect(JSON.parse(jobs[0]?.hints_json || "{}")).toEqual({ deep_organize: true });

    const sessionRes = await app.request("/api/v1/ingest/sessions/sess-1");
    expect(sessionRes.status).toBe(200);
    const sessionBody = (await sessionRes.json()) as { archive_job?: { job_id: string; status: string } };
    expect(sessionBody.archive_job?.job_id).toBe("job-1");
    expect(sessionBody.archive_job?.status).toBe("queued");
  });
});
